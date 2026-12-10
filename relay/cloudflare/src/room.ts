// SPDX-License-Identifier: MPL-2.0
// Le salon d'un Durable Object, sans dépendre du runtime Cloudflare : testable sous Node avec de faux sockets.
//
// Hibernation : quand le salon est calme, Cloudflare décharge l'objet ; sa mémoire est perdue et le constructeur
// rejoue au message suivant. La spec interdit de stocker (`ctx.storage`) : l'état du salon vit dans les pièces
// jointes des sockets ouverts (`serializeAttachment`, 16 Ko au plus chacune), et nulle part ailleurs.
// - Chaque socket porte sa part (clé, attente ou admis, cadence) et une copie de la part du salon (configuration,
//   bannis, admis, seq du chef). Un seul socket ouvert suffit pour tout retrouver.
// - Quand le dernier socket se ferme, le salon est oublié (le chef le recrée avec `create`). Le relais Node, lui,
//   garde un salon vide 15 min.

import { type Handshake, type RelayAction, type RoomConfig, type RoomSnapshot, CLOSE_EXCLUDED, Relay, fromHex, hex } from "@wingpulse/core";

/** Ce que le salon utilise d'un WebSocket Cloudflare (côté serveur, accepté en Hibernation). */
export interface HSocket {
	send(m: Uint8Array): void;
	close(code?: number, reason?: string): void;
	serializeAttachment(v: unknown): void;
	deserializeAttachment(): unknown;
}

/** Ce que le salon utilise de `DurableObjectState`. */
export interface HState {
	acceptWebSocket(ws: HSocket, tags?: string[]): void;
	getWebSockets(tag?: string): HSocket[];
}

/** Au-delà, plus aucune nouvelle clé n'entre : la part du salon doit tenir dans une pièce jointe (16 Ko). */
export const MAX_BANNED = 100;

type SocketPart = RoomSnapshot["sockets"][number];
interface RoomPart {
	readonly v: 1;
	readonly roomId: string;
	readonly relayAuth: string;
	readonly chefEd: string;
	readonly expires: number;
	readonly maxMembers: number;
	readonly chefSeq: number;
	readonly banned: string[];
	readonly tempBanned: [string, number][];
	readonly everAdmitted: string[];
	readonly cadence: RoomSnapshot["cadence"];
}
interface Attachment {
	readonly room: RoomPart;
	readonly me: SocketPart;
}
/** Socket remplacé (même clé revenue), exclu ou déjà traité : sa fermeture ne touche plus au salon. */
const GONE = { gone: true } as const;

const isAttachment = (a: unknown): a is Attachment =>
	typeof a === "object" && a !== null && "room" in a && "me" in a && (a as Attachment).room.v === 1;

export type JoinStatus = 101 | 403 | 503;

export class RoomHost {
	readonly #state: HState;
	readonly #now: () => number;
	#relay: Relay | null = null;
	#config: RoomConfig | null = null;
	#roomJson = "";

	constructor(state: HState, now: () => number) {
		this.#state = state;
		this.#now = now;
		this.#restore();
	}

	/** Réveil après hibernation : la part du salon d'un socket ouvert, plus la part de chacun. */
	#restore(): void {
		const parts = this.#state.getWebSockets().map((ws) => ws.deserializeAttachment()).filter(isAttachment);
		const first = parts[0];
		if (!first) return;
		const r = first.room;
		this.#config = { roomId: fromHex(r.roomId), relayAuth: fromHex(r.relayAuth), chefEd: fromHex(r.chefEd), expires: r.expires, maxMembers: r.maxMembers };
		const snap: RoomSnapshot = { chefSeq: r.chefSeq, banned: r.banned, tempBanned: r.tempBanned, everAdmitted: r.everAdmitted, cadence: r.cadence, sockets: parts.map((p) => p.me) };
		this.#relay = new Relay(this.#config, snap);
		this.#roomJson = JSON.stringify(r);
	}

	/** Salon en mémoire (tests). */
	get open(): boolean {
		return this.#relay !== null;
	}

	/**
	 * Jonction (spec §3). `roomIdHex` vient du chemin ; l'objet est déjà celui de ce salon (`idFromName`).
	 * 101 : `server` est accepté en Hibernation. Sinon il n'est pas accepté, et la réponse reste nue.
	 */
	async join(roomIdHex: string, hs: Handshake, server: HSocket): Promise<JoinStatus> {
		const nowS = Math.floor(this.#now() / 1000);
		const k = hex(hs.pub);
		let created = false;
		if (!this.#relay) {
			if (!hs.create) return 403;
			const cfg: RoomConfig = { roomId: fromHex(roomIdHex), relayAuth: hs.create.relayAuth, chefEd: hs.pub, expires: hs.create.expires, maxMembers: hs.create.maxMembers };
			const relay = new Relay(cfg);
			const v = await relay.join(hs.pub, hs.t, hs.proof, hs.sig, nowS);
			if (v.action !== "accepter") return 403;
			if (this.#relay) return 403; // créé entre-temps par une autre jonction
			this.#relay = relay;
			this.#config = cfg;
			created = true;
		} else {
			if (hs.create) return 403; // le salon existe : création refusée (spec §3)
			const snap = this.#relay.snapshot();
			if (snap.banned.length >= MAX_BANNED && !snap.everAdmitted.includes(k)) return 503;
			const v = await this.#relay.join(hs.pub, hs.t, hs.proof, hs.sig, nowS);
			if (v.action !== "accepter") return 403;
		}
		// Même clé revenue : l'ancien socket est remplacé (comme le relais Node).
		for (const old of this.#state.getWebSockets(k)) {
			old.serializeAttachment(GONE);
			this.#closeQuietly(old, 1008);
		}
		this.#state.acceptWebSocket(server, [k]);
		this.#save(k, server, created);
		return 101;
	}

	/** `webSocketMessage` : binaire seulement ; un texte ferme le socket (1008). */
	async message(ws: HSocket, data: ArrayBuffer | string): Promise<void> {
		const a = ws.deserializeAttachment();
		if (!isAttachment(a) || !this.#relay) return void this.#closeQuietly(ws, 1008);
		if (typeof data === "string") {
			this.#drop(ws, a.me.pub);
			return void this.#closeQuietly(ws, 1008);
		}
		const m = new Uint8Array(data);
		const act = await this.#relay.receive(fromHex(a.me.pub), m, this.#now());
		this.#apply(ws, a.me.pub, act, m);
		if (act.action !== "fermer") this.#save(a.me.pub, ws, false);
	}

	/** `webSocketClose` (avec son code) / `webSocketError` (sans code). 1000 = départ volontaire, comme sur Node. */
	close(ws: HSocket, code?: number): void {
		if (!isAttachment(ws.deserializeAttachment())) return; // remplacé, exclu ou déjà traité
		this.#drop(ws, (ws.deserializeAttachment() as Attachment).me.pub, code === 1000);
		this.#closeQuietly(ws, 1000);
	}

	#drop(ws: HSocket, k: string, voluntary = false): void {
		ws.serializeAttachment(GONE);
		if (voluntary) this.#relay?.leave(fromHex(k));
		else this.#relay?.disconnect(fromHex(k));
		if (this.#live().length === 0) {
			// Dernier socket parti : le salon est oublié, il n'en reste rien.
			this.#relay = null;
			this.#config = null;
			this.#roomJson = "";
		} else this.#save(null, null, false);
	}

	/** Sockets encore membres du salon (attachement valide). */
	#live(): HSocket[] {
		return this.#state.getWebSockets().filter((ws) => isAttachment(ws.deserializeAttachment()));
	}

	#closeQuietly(ws: HSocket, code: number): void {
		try {
			ws.close(code);
		} catch {
			/* déjà fermé */
		}
	}

	#apply(ws: HSocket, from: string, act: RelayAction, m: Uint8Array): void {
		switch (act.action) {
			case "diffuser":
			case "transmettre":
				for (const to of act.to) for (const s of this.#state.getWebSockets(hex(to))) if (isAttachment(s.deserializeAttachment())) s.send(m);
				return;
			case "fermer":
				// Le relais a déjà retiré ce socket.
				this.#drop(ws, from);
				this.#closeQuietly(ws, act.code);
				return;
			case "executer":
				if (act.op === "exclure")
					for (const s of this.#state.getWebSockets(hex(act.target))) {
						if (!isAttachment(s.deserializeAttachment())) continue;
						s.serializeAttachment(GONE);
						this.#closeQuietly(s, CLOSE_EXCLUDED);
					}
				return;
			default:
				return;
		}
	}

	/**
	 * Écrit les pièces jointes : celle du socket `k` (sa part a pu changer), et toutes si la part du salon a changé.
	 * `all` force l'écriture de toutes (création).
	 */
	#save(k: string | null, ws: HSocket | null, all: boolean): void {
		if (!this.#relay || !this.#config) return;
		const snap = this.#relay.snapshot();
		const c = this.#config;
		const room: RoomPart = {
			v: 1, roomId: hex(c.roomId), relayAuth: hex(c.relayAuth), chefEd: hex(c.chefEd), expires: c.expires, maxMembers: c.maxMembers,
			chefSeq: snap.chefSeq, banned: snap.banned, tempBanned: snap.tempBanned, everAdmitted: snap.everAdmitted, cadence: snap.cadence,
		};
		const json = JSON.stringify(room);
		const parts = new Map(snap.sockets.map((s) => [s.pub, s]));
		const write = (s: HSocket, pub: string) => {
			const me = parts.get(pub);
			if (me) s.serializeAttachment({ room, me } satisfies Attachment);
		};
		if (all || json !== this.#roomJson) {
			this.#roomJson = json;
			for (const s of this.#live()) write(s, (s.deserializeAttachment() as Attachment).me.pub);
		}
		if (k && ws) write(ws, k);
	}
}
