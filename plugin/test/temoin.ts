// SPDX-License-Identifier: MPL-2.0
// Relais témoin : un mandataire WebSocket qui se place exactement là où est le relais (ou Cloudflare), enregistre
// chaque octet de chaque poignée de main et de chaque trame, et peut agir comme un relais malveillant (modifier,
// rejouer). Le scénario fait tourner un vrai groupe de trois moteurs du plugin à travers lui, puis l'analyse dit ce
// qu'un relais voit vraiment. Utilisé par `temoin.test.ts` (relais local).

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeInvitation, hex } from "@wingpulse/core";
import { WebSocketServer } from "ws";
import { GroupEngine } from "../src/engine.ts";

export type Dir = "vers le relais" | "depuis le relais";
export interface Captured {
	readonly conn: number;
	readonly dir: Dir;
	readonly bytes: Uint8Array;
	/** Trame modifiée par le témoin avant de la transmettre. */
	tampered?: boolean;
}
export interface Handshake {
	readonly conn: number;
	readonly path: string;
	readonly protocols: readonly string[];
	accepted: boolean;
}

/** Modification d'une trame en transit : rend les octets à transmettre (ou les mêmes). */
export type Tamper = (c: Captured) => Uint8Array;

export interface Tap {
	/** `127.0.0.1:<port>` : l'hôte à mettre dans le lien du groupe. */
	readonly host: string;
	readonly frames: Captured[];
	readonly handshakes: Handshake[];
	tamper: Tamper | null;
	/** Envoie des octets au client de la connexion `conn`, comme si le relais les avait relayés (rejeu). */
	inject(conn: number, bytes: Uint8Array): void;
	close(): Promise<void>;
}

/** `upstream` : `ws://127.0.0.1:8787` (relais local) ou `wss://relais.example.org` (relais en ligne). */
export async function startTap(upstream: string): Promise<Tap> {
	const frames: Captured[] = [];
	const handshakes: Handshake[] = [];
	const clients = new Map<number, import("ws").WebSocket>();
	const ups = new Set<WebSocket>();
	const chosen = new WeakMap<object, string>();
	const wss = new WebSocketServer({ noServer: true, handleProtocols: (_p, req) => chosen.get(req) ?? false });
	const server = createServer((_q, r) => void r.writeHead(404).end());
	let n = 0;
	const tap: Tap = {
		host: "",
		frames,
		handshakes,
		tamper: null,
		inject(conn, bytes) {
			clients.get(conn)?.send(bytes);
		},
		async close() {
			for (const u of ups) u.close();
			for (const c of clients.values()) c.terminate();
			await new Promise<void>((ok) => server.close(() => ok()));
		},
	};

	server.on("upgrade", (req, socket, head) => {
		const conn = ++n;
		const path = req.url ?? "/";
		const protocols = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
		const hs: Handshake = { conn, path, protocols, accepted: false };
		handshakes.push(hs);
		const up = new WebSocket(upstream + path, protocols);
		up.binaryType = "arraybuffer";
		ups.add(up);
		const early: Uint8Array[] = [];
		let client: import("ws").WebSocket | null = null;
		const down = (b: Uint8Array) => {
			const c: Captured = { conn, dir: "depuis le relais", bytes: b };
			frames.push(c);
			let out = b;
			if (tap.tamper) {
				out = tap.tamper(c);
				if (out !== b) c.tampered = true;
			}
			client!.send(out);
		};
		up.onmessage = (ev) => {
			const b = new Uint8Array(ev.data as ArrayBuffer).slice();
			if (client) down(b);
			else early.push(b);
		};
		up.onerror = () => {
			if (!hs.accepted) socket.destroy();
		};
		up.onclose = () => {
			ups.delete(up);
			if (client) client.close();
			else socket.destroy();
		};
		up.onopen = () => {
			hs.accepted = true;
			chosen.set(req, up.protocol);
			wss.handleUpgrade(req, socket, head, (c) => {
				client = c;
				clients.set(conn, c);
				for (const b of early.splice(0)) down(b);
				c.on("message", (data) => {
					const b = Uint8Array.from(data as Buffer);
					frames.push({ conn, dir: "vers le relais", bytes: b });
					if (up.readyState === WebSocket.OPEN) up.send(b);
				});
				c.on("close", () => {
					clients.delete(conn);
					up.close();
				});
			});
		};
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	(tap as { host: string }).host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
	return tap;
}

// ---------- scénario ----------

export const NICKS = ["Vortex", "Talia", "Iskra"] as const;

export interface ScenarioResult {
	readonly secrets: { label: string; bytes: Uint8Array }[];
	/** Le témoin a modifié des trames de Talia vers le chef : le chef les a rejetées (sa vue n'a pas bougé). */
	readonly tamper: { altered: number; chefBefore: number | null; iskraSaw: number | null; chefDuring: number | null; chefAfter: number | null };
	/** Le témoin a rejoué au chef une ancienne trame de Talia : le chef l'a ignorée. */
	readonly replay: { replayed: number; chefBefore: number | null; chefAfter: number | null };
}

async function until<T>(what: string, f: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
	const end = Date.now() + timeoutMs;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error(`délai dépassé : ${what}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const senderOf = (b: Uint8Array) => hex(b.subarray(4, 36));

/** Un vrai groupe (chef + 2 membres) à travers le témoin, puis modification et rejeu de trames par le témoin. */
export async function runScenario(tap: Tap, log: (s: string) => void = () => {}): Promise<ScenarioResult> {
	const opts = { allowLoopbackPlaintext: true };
	const [chef, talia, iskra] = [new GroupEngine(opts), new GroupEngine(opts), new GroupEngine(opts)];
	const healthOf = (e: GroupEngine, nick: string) => e.view().allies.find((a) => a.nick === nick)?.health ?? null;
	try {
		chef.setProfile({ nick: "Vortex", role: 0 });
		chef.setSnapshot({ healthPercent: 100, locomotion: "seated", condition: "alive" });
		await chef.createGroup({ host: tap.host, maxMembers: 4 });
		await until("chef connecté", () => chef.view().status === "membre");
		const link = chef.view().link!;
		const s = decodeInvitation(link).s;
		log("le chef a créé le groupe");

		let taliaPub = "";
		for (const [e, nick] of [[talia, "Talia"], [iskra, "Iskra"]] as const) {
			e.setProfile({ nick, role: 5 });
			e.setSnapshot({ healthPercent: 100, locomotion: "on_foot", condition: "alive" });
			const before = tap.handshakes.length;
			await e.joinGroup(link);
			await until(`${nick} en attente`, () => e.view().status === "attente");
			const p = await until(`${nick} vu par le chef`, () => chef.view().pending.find((x) => x.nick === nick));
			await chef.admit(p.id);
			await until(`${nick} admis`, () => e.view().status === "membre");
			if (nick === "Talia") {
				const conns = new Set(tap.handshakes.slice(before).map((h) => h.conn));
				taliaPub = senderOf(tap.frames.find((f) => conns.has(f.conn) && f.dir === "vers le relais")!.bytes);
			}
			log(`${nick} a rejoint (salle d'attente, admission)`);
		}
		const chefConn = 1;
		const fromTaliaToChef = (f: Captured) => f.conn === chefConn && f.dir === "depuis le relais" && f.bytes[1] === 1 && senderOf(f.bytes) === taliaPub;

		await until("Talia vue par le chef", () => healthOf(chef, "Talia") === 5);
		const old = await until("une trame de Talia vers le chef", () => tap.frames.findLast(fromTaliaToChef));

		// 1. Relais malveillant : il modifie un octet chiffré de chaque trame de Talia vers le chef.
		let altered = 0;
		tap.tamper = (f) => {
			if (!fromTaliaToChef(f)) return f.bytes;
			altered++;
			const b = f.bytes.slice();
			b[100]! ^= 0x01;
			return b;
		};
		const chefBefore = healthOf(chef, "Talia");
		talia.setSnapshot({ healthPercent: 15, locomotion: "on_foot", condition: "alive" });
		const iskraSaw = await until("changement vu par Iskra", () => {
			const h = healthOf(iskra, "Talia");
			return h !== null && h !== chefBefore && h;
		});
		await pause(7_000); // au moins deux trames modifiées
		const chefDuring = healthOf(chef, "Talia");
		tap.tamper = null;
		await until("changement vu par le chef sans modification", () => healthOf(chef, "Talia") === iskraSaw);
		const chefAfter = healthOf(chef, "Talia");
		log(`modification : ${altered} trames modifiées, toutes rejetées par le chef`);

		// 2. Relais malveillant : il rejoue au chef l'ancienne trame de Talia (santé 5/5).
		const replayBefore = healthOf(chef, "Talia");
		for (let i = 0; i < 3; i++) tap.inject(chefConn, old.bytes);
		await pause(1_500);
		const replayAfter = healthOf(chef, "Talia");
		log("rejeu : ancienne trame renvoyée 3 fois");

		const secrets = [
			...NICKS.map((nick) => ({ label: `pseudo « ${nick} »`, bytes: new TextEncoder().encode(nick) })),
			{ label: "secret du lien (16 octets)", bytes: s },
			{ label: "secret du lien (hexa)", bytes: new TextEncoder().encode(hex(s)) },
			{ label: "fin du lien (base32)", bytes: new TextEncoder().encode(link.slice(link.indexOf("#") + 1, link.indexOf("#") + 27)) },
		];
		return { secrets, tamper: { altered, chefBefore, iskraSaw, chefDuring, chefAfter }, replay: { replayed: 3, chefBefore: replayBefore, chefAfter: replayAfter } };
	} finally {
		await Promise.all([chef.leave(), talia.leave(), iskra.leave()]);
	}
}

// ---------- analyse ----------

const KIND = ["?", "état", "ordre au relais", "remise de clé", "présentation"];
/** Partie chiffrée de chaque type (spec §4) : AES-256-GCM, sans le nonce. L'ordre au relais (2) est en clair, voulu. */
const SEALED: Record<number, [number, number]> = { 1: [56, 136], 3: [88, 136], 4: [88, 136] };

function contains(hay: Uint8Array, needle: Uint8Array): boolean {
	outer: for (let i = 0; i + needle.length <= hay.length; i++) {
		for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
		return true;
	}
	return false;
}

function entropy(bytes: Uint8Array): number {
	const count = new Array<number>(256).fill(0);
	for (const b of bytes) count[b]!++;
	let h = 0;
	for (const c of count) if (c) h -= (c / bytes.length) * Math.log2(c / bytes.length);
	return h;
}

export interface Report {
	readonly frames: number;
	readonly handshakes: number;
	readonly sizes: Record<string, number>;
	readonly kinds: Record<string, number>;
	readonly leaks: string[];
	readonly sealedBytes: number;
	readonly entropyBits: number;
	/** Même mesure sur autant d'octets tirés au hasard (référence : une petite longueur ne peut pas atteindre 8). */
	readonly randomBits: number;
	readonly repeatedCiphertexts: number;
	/** Chaque trame reçue est identique, octet pour octet, à une trame envoyée : le relais ne déchiffre ni ne réécrit rien. */
	readonly forwardedUnchanged: boolean;
}

export function analyse(tap: Tap, secrets: ScenarioResult["secrets"]): Report {
	const enc = new TextEncoder();
	const sizes: Record<string, number> = {};
	const kinds: Record<string, number> = {};
	const leaks: string[] = [];
	const sealed: Uint8Array[] = [];
	const sent = new Set(tap.frames.filter((f) => f.dir === "vers le relais").map((f) => hex(f.bytes)));
	let forwardedUnchanged = true;
	for (const f of tap.frames) {
		sizes[f.bytes.length] = (sizes[f.bytes.length] ?? 0) + 1;
		if (f.dir === "vers le relais") kinds[KIND[f.bytes[1]!] ?? "?"] = (kinds[KIND[f.bytes[1]!] ?? "?"] ?? 0) + 1;
		if (f.dir === "depuis le relais" && !sent.has(hex(f.bytes))) forwardedUnchanged = false;
		const r = SEALED[f.bytes[1]!];
		if (r && f.dir === "vers le relais") sealed.push(f.bytes.subarray(r[0], r[1]));
		for (const s of secrets) if (contains(f.bytes, s.bytes)) leaks.push(`${s.label} dans une trame (${f.dir})`);
	}
	for (const h of tap.handshakes) {
		const raw = enc.encode(h.path + " " + h.protocols.join(","));
		for (const s of secrets) if (contains(raw, s.bytes)) leaks.push(`${s.label} dans une poignée de main`);
	}
	const all = new Uint8Array(sealed.reduce((n, b) => n + b.length, 0));
	let o = 0;
	for (const b of sealed) all.set(b, (o += b.length) - b.length);
	const seen = new Set<string>();
	let repeated = 0;
	for (const b of sealed) {
		const k = hex(b);
		if (seen.has(k)) repeated++;
		seen.add(k);
	}
	return {
		frames: tap.frames.length,
		handshakes: tap.handshakes.length,
		sizes,
		kinds,
		leaks: [...new Set(leaks)],
		sealedBytes: all.length,
		entropyBits: entropy(all),
		randomBits: entropy(crypto.getRandomValues(new Uint8Array(all.length))),
		repeatedCiphertexts: repeated,
		forwardedUnchanged,
	};
}

/** Rapport lisible (FR), avec une trame d'état en hexadécimal : ce que le relais a sous les yeux. */
export function formatReport(tap: Tap, r: Report, s: ScenarioResult): string {
	const sample = tap.frames.find((f) => f.dir === "vers le relais" && f.bytes[1] === 1)?.bytes;
	const line = (b: Uint8Array, a: number, z: number) => hex(b.subarray(a, z)).replace(/(..)/g, "$1 ").trim();
	const ok = (b: boolean) => (b ? "OK " : "ÉCHEC");
	const out = [
		"Relais témoin : ce qu'un relais voit d'un groupe",
		"",
		`Poignées de main : ${r.handshakes} · trames : ${r.frames} · tailles : ${Object.entries(r.sizes).map(([k, v]) => `${k} octets × ${v}`).join(", ")}`,
		`Types envoyés : ${Object.entries(r.kinds).map(([k, v]) => `${k} × ${v}`).join(", ")}`,
		"",
		`[${ok(r.leaks.length === 0)}] Aucun pseudo ni secret du lien en clair (cherchés dans chaque octet)${r.leaks.length ? " : " + r.leaks.join(" ; ") : ""}`,
		`[${ok(Object.keys(r.sizes).length === 1)}] Une seule taille de trame : la taille ne trahit ni le type ni le contenu`,
		`[${ok(r.entropyBits > r.randomBits - 0.1)}] Partie chiffrée indiscernable du hasard : ${r.entropyBits.toFixed(3)} bits par octet sur ${r.sealedBytes} octets, ${r.randomBits.toFixed(3)} pour du vrai hasard de même longueur`,
		`[${ok(r.repeatedCiphertexts === 0)}] Aucun chiffré répété, même quand l'état ne change pas (${r.repeatedCiphertexts} répétition)`,
		`[${ok(r.forwardedUnchanged)}] Le relais transmet les trames sans les ouvrir (octet pour octet)`,
		`[${ok(s.tamper.altered > 0 && s.tamper.chefDuring === s.tamper.chefBefore && s.tamper.chefAfter === s.tamper.iskraSaw)}] Trames modifiées par le relais rejetées (signature, chiffrement authentifié) : ${s.tamper.altered} modifiées, le chef est resté à ${s.tamper.chefDuring}/5 pendant qu'Iskra voyait ${s.tamper.iskraSaw}/5`,
		`[${ok(s.replay.chefAfter === s.replay.chefBefore)}] Ancienne trame rejouée par le relais ignorée : le chef reste à ${s.replay.chefAfter}/5 (la trame rejouée disait 5/5)`,
	];
	if (sample) {
		out.push(
			"",
			"Une trame d'état telle que le relais la reçoit (200 octets) :",
			`  en clair, signé : version, type, époque     ${line(sample, 0, 4)}`,
			`  en clair, signé : clé publique de l'émetteur ${line(sample, 4, 20)} …`,
			`  en clair, signé : numéro et heure          ${line(sample, 36, 44)}`,
			`  nonce                                     ${line(sample, 44, 56)}`,
			`  CHIFFRÉ (santé, posture, pseudo, rôle…)   ${line(sample, 56, 80)} …`,
			`  signature                                 ${line(sample, 136, 152)} …`,
		);
	}
	return out.join("\n");
}
