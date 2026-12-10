// SPDX-License-Identifier: MPL-2.0
// Règles du relais aveugle (spec §3 et §8), sans réseau : l'hôte (Durable Object, serveur Node) appelle `join`,
// `receive` et `disconnect`, puis applique l'action rendue. Le relais ne déchiffre rien et ne stocke rien sur disque.

import { type Bytes, equal, fromHex, hex, isZero, readU32, slice } from "./bytes.ts";
import { ANNOUNCE_SHA256, ANNOUNCE_SIG, ANNOUNCE_VERSION } from "./announce.ts";
import { verify } from "./crypto.ts";
import { Kind, MSG_LEN, Op, SIGNED_END, VERSION, isKind } from "./frame.ts";
import { joinProof, joinSigData } from "./keys.ts";
import { Serial } from "./serial.ts";

/**
 * Code de fermeture d'un socket exclu ou refusé par le chef (brouillon 4) : distinct de 1008, gardé pour les fautes,
 * pour que le client dise « le chef t'a exclu » et non « coupé pour une faute ». Non authentifié (voir spec §7).
 */
export const CLOSE_EXCLUDED = 4001;

/**
 * Seule route HTTP du relais hors salons : la dernière version du plugin, signée par l'auteur (`announce.ts`), que le
 * relais transmet telle quelle pour que les plugins annoncent une mise à jour (ils ne téléchargent rien).
 * Corps fixe `{ "version", "sha256", "sig" }`.
 */
export const VERSION_PATH = "/v1/version";

/** Corps de `GET /v1/version`, ou `null` (route absente → 404) si l'annonce n'est pas réglée ou mal formée. */
export function versionBody(version: string | undefined, sha256: string | undefined, sig: string | undefined): string | null {
	const sha = sha256?.toLowerCase();
	const s = sig?.toLowerCase();
	if (!version || !ANNOUNCE_VERSION.test(version) || !sha || !ANNOUNCE_SHA256.test(sha) || !s || !ANNOUNCE_SIG.test(s)) return null;
	return JSON.stringify({ version, sha256: sha, sig: s });
}

/**
 * Version du relais lui-même (code de `relay/`), lue sur `GET /v1/relay` pour savoir si un relais déployé est à jour.
 * Toujours présente, sans réglage. Garder égale à la `version` de `relay/cloudflare` et `relay/node` (un test le vérifie).
 */
export const RELAY_VERSION = "0.3.0";
export const RELAY_INFO_PATH = "/v1/relay";

/** Corps fixe de `GET /v1/relay` : version du relais et version du protocole des trames. */
export function relayInfoBody(): string {
	return JSON.stringify({ relay: RELAY_VERSION, protocol: VERSION });
}

export const JOIN_SKEW_S = 60;
export const ORDER_SKEW_S = 15;
export const MAX_WAITING = 8;
export const MAX_MEMBERS = 24;
export const STATE_MIN_GAP_MS = 2500;
export const MAX_STRIKES = 3;
export const STRIKE_BAN_S = 600;
/**
 * Bannis temporaires gardés à la fois : ils ne viennent que de membres admis (≤ 24), et leur liste doit tenir dans la pièce
 * jointe de 16 Ko du salon sur Cloudflare. Au-delà, le plus anciennement banni sort.
 */
export const MAX_TEMP_BANNED = 24;
export const HELLO_MIN_GAP_MS = 10_000;

export interface RoomConfig {
	readonly roomId: Uint8Array;
	readonly relayAuth: Uint8Array;
	readonly chefEd: Uint8Array;
	/** Fin de validité du lien, secondes Unix. */
	readonly expires: number;
	/** Membres admis, chef non compris (≤ 24). */
	readonly maxMembers: number;
}

export type SocketState = "attente" | "admis";

export type RelayAction =
	| { action: "accepter"; state: SocketState }
	| { action: "refuser"; reason: string }
	| { action: "diffuser"; to: Bytes[] }
	| { action: "transmettre"; to: Bytes[] }
	| { action: "jeter"; reason: string }
	| { action: "executer"; op: "admettre"; target: Bytes }
	| { action: "executer"; op: "exclure"; target: Bytes; closeSocket: boolean }
	| { action: "fermer"; code: 1008 | 1009; reason: string; banUntilS?: number };

interface Sock {
	pub: Bytes;
	state: SocketState;
	lastHelloMs: number | null;
}

/**
 * Cadence de l'état, par clé (et non par socket) : une reconnexion ne remet pas les fautes à zéro (audit, point 4).
 * Entrée créée à la première trame d'état, supprimée au départ, à l'exclusion et au bannissement.
 */
interface Cadence {
	lastStateMs: number | null;
	strikes: number;
}

/** État du salon, sérialisable (Hibernation : à garder dans les attachements des sockets, jamais sur disque). */
export interface RoomSnapshot {
	readonly chefSeq: number;
	readonly banned: string[];
	readonly tempBanned: [string, number][];
	readonly everAdmitted: string[];
	readonly cadence: { pub: string; lastStateMs: number | null; strikes: number }[];
	readonly sockets: { pub: string; state: SocketState; lastHelloMs: number | null }[];
}

export class Relay {
	readonly #c: RoomConfig;
	readonly #serial = new Serial();
	#sockets = new Map<string, Sock>();
	#banned = new Set<string>();
	#tempBanned = new Map<string, number>();
	#everAdmitted = new Set<string>();
	#cadence = new Map<string, Cadence>();
	#chefSeq = 0;

	constructor(c: RoomConfig, snapshot?: RoomSnapshot) {
		if (c.maxMembers < 1 || c.maxMembers > MAX_MEMBERS) throw new Error("max_members hors 1..24");
		this.#c = c;
		if (snapshot) {
			this.#chefSeq = snapshot.chefSeq;
			this.#banned = new Set(snapshot.banned);
			this.#tempBanned = new Map(snapshot.tempBanned);
			this.#everAdmitted = new Set(snapshot.everAdmitted);
			this.#cadence = new Map(snapshot.cadence.map((c) => [c.pub, { lastStateMs: c.lastStateMs, strikes: c.strikes }]));
			this.#sockets = new Map(snapshot.sockets.map((s) => [s.pub, { ...s, pub: fromHex(s.pub) }]));
		}
	}

	snapshot(): RoomSnapshot {
		return {
			chefSeq: this.#chefSeq,
			banned: [...this.#banned],
			tempBanned: [...this.#tempBanned],
			everAdmitted: [...this.#everAdmitted],
			cadence: [...this.#cadence].map(([pub, c]) => ({ pub, lastStateMs: c.lastStateMs, strikes: c.strikes })),
			sockets: [...this.#sockets.values()].map((s) => ({ ...s, pub: hex(s.pub) })),
		};
	}

	/**
	 * Jonction (`Sec-WebSocket-Protocol` : `sender_pub`, `t`, `proof`, `sig`). La preuve établit l'appartenance au
	 * groupe ; la signature prouve que le client détient la clé `pub` (sinon n'importe quel membre prendrait la place
	 * d'un autre, y compris celle du chef).
	 */
	join(pub: Uint8Array, t: number, proof: Uint8Array, sig: Uint8Array, nowS: number): Promise<RelayAction> {
		return this.#serial.run(async () => {
			if (pub.length !== 32) return { action: "refuser", reason: "clé invalide" };
			const k = hex(pub);
			const expected = await joinProof(this.#c.relayAuth, this.#c.roomId, pub, t);
			if (!equal(proof, expected)) return { action: "refuser", reason: "preuve invalide" };
			if (!(await verify(pub, sig, joinSigData(this.#c.roomId, pub, t)))) return { action: "refuser", reason: "signature de jonction invalide" };
			if (Math.abs(t - nowS) > JOIN_SKEW_S) return { action: "refuser", reason: "horodatage hors ±60 s" };
			if (this.#banned.has(k)) return { action: "refuser", reason: "clé bannie" };
			const until = this.#tempBanned.get(k);
			if (until !== undefined && nowS < until) return { action: "refuser", reason: "clé bannie 10 min (cadence)" };
			if (!this.#everAdmitted.has(k) && nowS > this.#c.expires) return { action: "refuser", reason: "invitation expirée" };
			const isChef = equal(pub, this.#c.chefEd);
			const waiting = [...this.#sockets.values()].filter((s) => s.state === "attente").length;
			if (!isChef && !this.#everAdmitted.has(k) && waiting >= MAX_WAITING) return { action: "refuser", reason: "salle d'attente pleine" };
			const state: SocketState = isChef || this.#everAdmitted.has(k) ? "admis" : "attente";
			if (state === "admis") this.#everAdmitted.add(k);
			this.#sockets.set(k, { pub: Uint8Array.from(pub), state, lastHelloMs: null });
			return { action: "accepter", state };
		});
	}

	/**
	 * Le socket de `pub` s'est fermé par une coupure (réseau, client qui redémarre). Le membre admis reste admis :
	 * il revient sans le chef (spec §3, retour après coupure).
	 */
	disconnect(pub: Uint8Array): void {
		this.#sockets.delete(hex(pub));
	}

	/**
	 * Départ volontaire (fermeture normale 1000, « Quitter le groupe ») : le membre n'est plus admis. Pour revenir, il
	 * repasse par la salle d'attente (spec §7, audit point 3).
	 */
	leave(pub: Uint8Array): void {
		const k = hex(pub);
		this.#sockets.delete(k);
		this.#everAdmitted.delete(k);
		this.#cadence.delete(k);
	}

	/** Message de 200 octets reçu sur le socket authentifié `fromPub`. `nowMs` : horloge du relais. */
	receive(fromPub: Uint8Array, m: Uint8Array, nowMs: number): Promise<RelayAction> {
		return this.#serial.run(() => this.#receive(fromPub, m, nowMs));
	}

	/** Bannissement temporaire : purge les expirés, borne la liste (voir `MAX_TEMP_BANNED`). */
	#tempBan(k: string, untilS: number, nowS: number): void {
		for (const [x, u] of this.#tempBanned) if (u <= nowS) this.#tempBanned.delete(x);
		this.#tempBanned.set(k, untilS);
		while (this.#tempBanned.size > MAX_TEMP_BANNED) this.#tempBanned.delete(this.#tempBanned.keys().next().value as string); // le plus anciennement banni
	}

	#close(k: string, code: 1008 | 1009, reason: string, banUntilS?: number): RelayAction {
		this.#sockets.delete(k);
		if (banUntilS !== undefined) {
			this.#cadence.delete(k); // la sanction est le bannissement : les fautes repartent après

			return { action: "fermer", code, reason, banUntilS };
		}
		return { action: "fermer", code, reason };
	}

	#admittedExcept(k: string): Bytes[] {
		return [...this.#sockets.entries()].filter(([x, s]) => x !== k && s.state === "admis").map(([, s]) => s.pub);
	}

	async #receive(fromPub: Uint8Array, m: Uint8Array, nowMs: number): Promise<RelayAction> {
		const k = hex(fromPub);
		const so = this.#sockets.get(k);
		const nowS = Math.floor(nowMs / 1000);
		if (!so) return { action: "jeter", reason: "socket inconnu" };
		if (m.length !== MSG_LEN) return this.#close(k, 1009, "taille");
		if (m[0] !== VERSION || !isKind(m[1]!)) return this.#close(k, 1008, "version ou type inconnu");
		if (!equal(m.subarray(4, 36), so.pub)) return this.#close(k, 1008, "sender_pub ≠ jonction");
		const isChef = equal(so.pub, this.#c.chefEd);

		switch (m[1]) {
			case Kind.State: {
				if (so.state !== "admis") return this.#close(k, 1008, "état envoyé depuis la salle d'attente");
				const c = this.#cadence.get(k) ?? { lastStateMs: null, strikes: 0 };
				if (c.lastStateMs !== null && nowMs - c.lastStateMs < STATE_MIN_GAP_MS) {
					c.strikes++;
					this.#cadence.set(k, c);
					if (c.strikes > MAX_STRIKES) {
						this.#tempBan(k, nowS + STRIKE_BAN_S, nowS);
						return this.#close(k, 1008, `cadence, faute ${c.strikes}`, nowS + STRIKE_BAN_S);
					}
					return { action: "jeter", reason: `cadence, faute ${c.strikes}` };
				}
				c.lastStateMs = nowMs; // seule une trame diffusée remet l'horloge à zéro
				this.#cadence.set(k, c);
				return { action: "diffuser", to: this.#admittedExcept(k) };
			}
			case Kind.Order: {
				if (!isChef) return this.#close(k, 1008, "ordre d'un non-chef");
				if (!(await verify(so.pub, m.subarray(SIGNED_END), m.subarray(0, SIGNED_END)))) return { action: "jeter", reason: "ordre : signature" };
				const seq = readU32(m, 36);
				const t = readU32(m, 40);
				if (seq <= this.#chefSeq) return { action: "jeter", reason: "ordre : rejeu (seq)" };
				if (Math.abs(t - nowS) > ORDER_SKEW_S) return { action: "jeter", reason: "ordre : horodatage" };
				const op = m[44];
				const target = slice(m, 45, 77);
				const tk = hex(target);
				if ((op !== Op.Admit && op !== Op.Exclude) || !isZero(m.subarray(77, SIGNED_END))) return { action: "jeter", reason: "ordre non conforme" };
				this.#chefSeq = seq;
				if (op === Op.Admit) {
					const ts = this.#sockets.get(tk);
					if (!ts || ts.state !== "attente") return { action: "jeter", reason: "admission : pas en attente" };
					if (this.#everAdmitted.size - 1 >= this.#c.maxMembers) return { action: "jeter", reason: "admission : groupe plein" };
					ts.state = "admis";
					this.#everAdmitted.add(tk);
					return { action: "executer", op: "admettre", target };
				}
				if (equal(target, this.#c.chefEd)) return { action: "jeter", reason: "exclusion du chef" };
				this.#banned.add(tk);
				this.#everAdmitted.delete(tk);
				this.#cadence.delete(tk);
				const closeSocket = this.#sockets.delete(tk);
				return { action: "executer", op: "exclure", target, closeSocket };
			}
			case Kind.KeyWrap: {
				if (!isChef) return this.#close(k, 1008, "remise de clé d'un non-chef");
				const ts = this.#sockets.get(hex(m.subarray(44, 76)));
				if (!ts || ts.state !== "admis") return { action: "jeter", reason: "destinataire absent ou non admis" };
				return { action: "transmettre", to: [ts.pub] };
			}
			case Kind.Hello: {
				if (so.state !== "attente") return { action: "jeter", reason: "présentation d'un membre déjà admis" };
				if (so.lastHelloMs !== null && nowMs - so.lastHelloMs < HELLO_MIN_GAP_MS) return { action: "jeter", reason: "présentation trop rapprochée" };
				so.lastHelloMs = nowMs;
				const chef = this.#sockets.get(hex(this.#c.chefEd));
				return chef ? { action: "transmettre", to: [chef.pub] } : { action: "jeter", reason: "chef absent" };
			}
			default:
				return this.#close(k, 1008, "type inconnu");
		}
	}
}
