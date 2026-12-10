// SPDX-License-Identifier: MPL-2.0
// Bout en bout en local (127.0.0.1 seulement) : vrai serveur `ws`, vrais clients WebSocket de Node, sessions de core/.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Bytes, type StateContent, ChefInbox, ChefSession, MemberSession, RELAY_VERSION, hex, relayUrl } from "@wingpulse/core";
import { readFileSync } from "node:fs";
import { type RelayServer, SUBPROTOCOL, startRelayServer } from "../src/server.ts";

let relay: RelayServer;
before(async () => {
	relay = await startRelayServer({ host: "127.0.0.1", port: 0 });
});
after(() => relay.close());

const nowS = () => Math.floor(Date.now() / 1000);

interface Client {
	ws: WebSocket;
	next(timeoutMs?: number): Promise<Bytes>;
	none(ms?: number): Promise<void>;
	closed: Promise<number>;
}

function connect(roomId: Uint8Array, protocols: string[]): Promise<Client> {
	return new Promise((ok, ko) => {
		const ws = new WebSocket(relayUrl(`127.0.0.1:${relay.port}`, roomId, { allowLoopbackPlaintext: true }), protocols);
		ws.binaryType = "arraybuffer";
		const queue: Bytes[] = [];
		const waiters: ((b: Bytes) => void)[] = [];
		ws.onmessage = (e) => {
			const b = new Uint8Array(e.data as ArrayBuffer);
			const w = waiters.shift();
			if (w) w(b);
			else queue.push(b);
		};
		const closed = new Promise<number>((r) => ws.addEventListener("close", (e) => r(e.code)));
		ws.onerror = () => ko(new Error("connexion refusée"));
		ws.onopen = () => {
			assert.equal(ws.protocol, SUBPROTOCOL);
			ok({
				ws,
				closed,
				next: (timeoutMs = 2000) =>
					new Promise((res, rej) => {
						const q = queue.shift();
						if (q) return res(q);
						const timer = setTimeout(() => rej(new Error("rien reçu")), timeoutMs);
						waiters.push((b) => {
							clearTimeout(timer);
							res(b);
						});
					}),
				none: async (ms = 300) => {
					await new Promise((r) => setTimeout(r, ms));
					assert.equal(queue.length, 0, "message inattendu");
				},
			});
		};
	});
}

async function protocols(s: MemberSession, create?: { relayAuth: Uint8Array; expires: number; max: number }): Promise<string[]> {
	const j = await s.joinParams(nowS());
	const p = [SUBPROTOCOL, `pub.${hex(j.pub)}`, `t.${j.t}`, `proof.${hex(j.proof)}`, `sig.${hex(j.sig)}`];
	if (create) p.push(`create.${hex(create.relayAuth)}.${create.expires}.${create.max}`);
	return p;
}

const content = (nick: string, extra: Partial<StateContent> = {}): StateContent => ({
	health: 4, locomotion: "seated", paused: false, role: 1, overlayOk: false, medicReq: 0, backupReq: 0, ackMedic: null, ackBackup: null, nick, backupTtlMin: 0, ...extra,
});

test("salon complet par le réseau local : admission, état, exclusion, retour refusé", async () => {
	const chef = await ChefSession.create({ host: "relais.example", nowS: nowS(), maxMembers: 4 });
	const cfg = await chef.roomConfig();
	const chefView = MemberSession.forChef(chef);
	const box = new ChefInbox(chef.x);

	// Sans `create`, un salon inconnu est refusé ; avec, le chef le crée.
	await assert.rejects(connect(cfg.roomId, await protocols(chefView)));
	const c = await connect(cfg.roomId, await protocols(chefView, { relayAuth: cfg.relayAuth, expires: cfg.expires, max: 4 }));
	assert.equal(relay.rooms(), 1);
	// Recréer un salon existant est refusé.
	const other = await MemberSession.fromLink(chef.link);
	await assert.rejects(connect(cfg.roomId, await protocols(other, { relayAuth: cfg.relayAuth, expires: cfg.expires, max: 4 })));

	// Talia et Iskra entrent en salle d'attente et se présentent.
	const sessions: Record<string, MemberSession> = {};
	const conns: Record<string, Client> = {};
	for (const nick of ["Talia", "Iskra"]) {
		sessions[nick] = await MemberSession.fromLink(chef.link);
		conns[nick] = await connect(cfg.roomId, await protocols(sessions[nick]));
		conns[nick].ws.send(await sessions[nick].hello({ nick, role: 2 }, nowS()));
		const h = await box.receive(await c.next(), nowS());
		assert.equal(h.result, "accepte");
		if (h.result !== "accepte") return;
		assert.equal(h.content.nick, nick);
		for (const o of await chef.admit({ pub: h.senderPub, x: h.memberX }, nowS())) c.ws.send(o.bytes);
		assert.deepEqual(await sessions[nick].receive(await conns[nick].next(), nowS()), { result: "cle_installee", epoch: 1 });
	}
	const talia = sessions.Talia!;
	const iskra = sessions.Iskra!;

	// Talia émet : le chef et Iskra la lisent.
	conns.Talia!.ws.send((await talia.state(content("Talia", { backupReq: 1 }), nowS()))!);
	for (const [who, conn] of [["chef", c], ["Iskra", conns.Iskra!]] as const) {
		const r = await (who === "chef" ? chefView : iskra).receive(await conn.next(), nowS());
		assert.equal(r.result, "accepte", who);
	}

	// Le chef exclut Iskra : son socket est fermé (4001, exclu par le chef), Talia reçoit la clé de l'époque 2.
	for (const o of await chef.exclude(iskra.ed.pub, nowS())) c.ws.send(o.bytes);
	chefView.setGroupKey(chef.epoch, chef.groupKey);
	assert.equal(await conns.Iskra!.closed, 4001);
	assert.deepEqual(await talia.receive(await conns.Talia!.next(), nowS()), { result: "cle_installee", epoch: 2 });

	// Iskra revient avec la même clé : refusée dès la poignée de main.
	await assert.rejects(connect(cfg.roomId, await protocols(iskra)));

	// Le chef émet à l'époque 2 (attendre la cadence de 2,5 s n'est pas nécessaire : c'est sa première trame).
	c.ws.send((await chefView.state(content("Vortex", { backupTtlMin: 10 }), nowS()))!);
	const r = await talia.receive(await conns.Talia!.next(), nowS());
	assert.equal(r.result, "accepte");
	if (r.result === "accepte") assert.equal(r.content.backupTtlMin, 10);

	// Un message texte, ou d'une autre taille que 200 octets, ferme le socket.
	conns.Talia!.ws.send("bonjour");
	assert.equal(await conns.Talia!.closed, 1008);
	c.ws.close();
});

test("relais : protocole absent ou chemin inconnu refusés", async () => {
	const fake = new Uint8Array(16);
	await assert.rejects(connect(fake, [SUBPROTOCOL]));
	await assert.rejects(connect(fake, ["autre"]));
});

test("relais Node : /v1/relay donne toujours la version du relais, égale à celle des paquets", async () => {
	for (const p of ["../package.json", "../../cloudflare/package.json"]) {
		const pkg = JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8")) as { version: string };
		assert.equal(pkg.version, RELAY_VERSION, `version de ${p}`);
	}
	const s = await startRelayServer({ host: "127.0.0.1", port: 0 });
	try {
		const r = await fetch(`http://127.0.0.1:${s.port}/v1/relay`);
		assert.equal(r.status, 200);
		assert.deepEqual(await r.json(), { relay: RELAY_VERSION, protocol: 1 });
		assert.equal((await fetch(`http://127.0.0.1:${s.port}/v1/relay?x=1`)).status, 404);
	} finally {
		await s.close();
	}
});

test("salon Node : un départ volontaire (1000) oublie le membre, une coupure (4000) non", async () => {
	const chef = await ChefSession.create({ host: "relais.example", nowS: nowS(), maxMembers: 4 });
	const cfg = await chef.roomConfig();
	const chefView = MemberSession.forChef(chef);
	const box = new ChefInbox(chef.x);
	const c = await connect(cfg.roomId, await protocols(chefView, { relayAuth: cfg.relayAuth, expires: cfg.expires, max: 4 }));
	const entrer = async (nick: string) => {
		const s = await MemberSession.fromLink(chef.link);
		const conn = await connect(cfg.roomId, await protocols(s));
		conn.ws.send(await s.hello({ nick, role: 2 }, nowS()));
		const h = await box.receive(await c.next(), nowS());
		assert.equal(h.result, "accepte");
		if (h.result !== "accepte") throw new Error("présentation refusée");
		for (const o of await chef.admit({ pub: h.senderPub, x: h.memberX }, nowS())) c.ws.send(o.bytes);
		assert.deepEqual(await s.receive(await conn.next(), nowS()), { result: "cle_installee", epoch: 1 });
		return { s, conn };
	};
	const pause = () => new Promise((r) => setTimeout(r, 150));

	// Départ volontaire : après le retour, le membre est de nouveau en attente, donc une trame d'état est refusée.
	const talia = await entrer("Talia");
	talia.conn.ws.close(1000);
	assert.equal(await talia.conn.closed, 1000);
	await pause();
	const taliaBack = await connect(cfg.roomId, await protocols(talia.s));
	taliaBack.ws.send((await talia.s.state(content("Talia"), nowS()))!);
	assert.equal(await taliaBack.closed, 1008);

	// Coupure : après le retour, Iskra est toujours admise, sa trame passe.
	const iskra = await entrer("Iskra");
	iskra.conn.ws.close(4000); // l'appli qui s'arrête : 1001 n'est pas permis côté client
	assert.equal(await iskra.conn.closed, 4000);
	await pause();
	const iskraBack = await connect(cfg.roomId, await protocols(iskra.s));
	iskraBack.ws.send((await iskra.s.state(content("Iskra"), nowS()))!);
	const issue = await Promise.race([iskraBack.closed, new Promise((r) => setTimeout(() => r("ouvert"), 300))]);
	assert.equal(issue, "ouvert");
	c.ws.close();
});
