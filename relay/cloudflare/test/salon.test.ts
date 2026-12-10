// SPDX-License-Identifier: MPL-2.0
// Le salon Cloudflare sous Node, avec un faux runtime Hibernation : mêmes règles que le relais Node, et l'état
// survit à un déchargement (nouvel objet reconstruit des seules pièces jointes).
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Bytes, type Handshake, type StateContent, ChefInbox, ChefSession, MemberSession, RELAY_VERSION, parseProtocols, hex } from "@wingpulse/core";
import { type HSocket, type HState, RoomHost } from "../src/room.ts";

/** Faux WebSocket serveur : clone structuré des pièces jointes (comme Cloudflare), et 16 Ko au plus. */
class FakeSocket implements HSocket {
	attachment: unknown = null;
	readonly inbox: Bytes[] = [];
	closed: number | null = null;
	tags: string[] = [];
	send(m: Uint8Array): void {
		if (this.closed !== null) throw new Error("socket fermé");
		this.inbox.push(Uint8Array.from(m));
	}
	close(code = 1000): void {
		if (this.closed === null) this.closed = code;
	}
	serializeAttachment(v: unknown): void {
		const c = structuredClone(v);
		assert.ok(JSON.stringify(c).length <= 16_384, "pièce jointe > 16 Ko");
		this.attachment = c;
	}
	deserializeAttachment(): unknown {
		return structuredClone(this.attachment);
	}
}

class FakeState implements HState {
	readonly sockets: FakeSocket[] = [];
	acceptWebSocket(ws: HSocket, tags: string[] = []): void {
		(ws as FakeSocket).tags = tags;
		this.sockets.push(ws as FakeSocket);
	}
	getWebSockets(tag?: string): HSocket[] {
		return this.sockets.filter((s) => s.closed === null && (tag === undefined || s.tags.includes(tag)));
	}
}

const nowS = () => Math.floor(Date.now() / 1000);
const buf = (b: Bytes): ArrayBuffer => b.slice().buffer;

async function hs(s: MemberSession, create?: { relayAuth: Uint8Array; expires: number; max: number }): Promise<Handshake> {
	const j = await s.joinParams(nowS());
	const p = ["wingpulse.v1", `pub.${hex(j.pub)}`, `t.${j.t}`, `proof.${hex(j.proof)}`, `sig.${hex(j.sig)}`];
	if (create) p.push(`create.${hex(create.relayAuth)}.${create.expires}.${create.max}`);
	return parseProtocols(p.join(", "))!;
}

const content = (nick: string, extra: Partial<StateContent> = {}): StateContent => ({
	health: 4, locomotion: "seated", paused: false, role: 1, overlayOk: false, medicReq: 0, backupReq: 0, ackMedic: null, ackBackup: null, nick, backupTtlMin: 0, ...extra,
});

test("salon Cloudflare : création, admission, diffusion, hibernation, exclusion, oubli", async () => {
	const state = new FakeState();
	let clock = Date.now();
	let host = new RoomHost(state, () => clock);
	const chef = await ChefSession.create({ host: "relais.example", nowS: nowS(), maxMembers: 4 });
	const cfg = await chef.roomConfig();
	const room = hex(cfg.roomId);
	const chefView = MemberSession.forChef(chef);
	const box = new ChefInbox(chef.x);
	const create = { relayAuth: cfg.relayAuth, expires: cfg.expires, max: 4 };

	// Salon inconnu sans `create` : refusé. Avec : créé.
	assert.equal(await host.join(room, await hs(chefView), new FakeSocket()), 403);
	const c = new FakeSocket();
	assert.equal(await host.join(room, await hs(chefView, create), c), 101);
	// Recréer un salon existant : refusé.
	assert.equal(await host.join(room, await hs(await MemberSession.fromLink(chef.link), create), new FakeSocket()), 403);

	// Talia et Iskra : salle d'attente, présentation, admission, clé.
	const s: Record<string, MemberSession> = {};
	const ws: Record<string, FakeSocket> = {};
	for (const nick of ["Talia", "Iskra"]) {
		s[nick] = await MemberSession.fromLink(chef.link);
		ws[nick] = new FakeSocket();
		assert.equal(await host.join(room, await hs(s[nick]), ws[nick]), 101);
		await host.message(ws[nick], buf(await s[nick].hello({ nick, role: 2 }, nowS())));
		const h = await box.receive(c.inbox.shift()!, nowS());
		assert.equal(h.result, "accepte");
		if (h.result !== "accepte") return;
		for (const o of await chef.admit({ pub: h.senderPub, x: h.memberX }, nowS())) await host.message(c, buf(o.bytes));
		assert.deepEqual(await s[nick].receive(ws[nick].inbox.shift()!, nowS()), { result: "cle_installee", epoch: 1 });
	}
	const talia = s.Talia!;
	const iskra = s.Iskra!;

	// Talia émet : le chef et Iskra la reçoivent.
	await host.message(ws.Talia!, buf((await talia.state(content("Talia"), nowS()))!));
	assert.equal((await chefView.receive(c.inbox.shift()!, nowS())).result, "accepte");
	assert.equal((await iskra.receive(ws.Iskra!.inbox.shift()!, nowS())).result, "accepte");

	// Hibernation : l'objet est déchargé, un nouveau est construit des seules pièces jointes.
	host = new RoomHost(state, () => clock);
	assert.ok(host.open, "salon retrouvé");
	// La cadence aussi a survécu : une 2e trame de Talia 1 s plus tard est jetée.
	clock += 1000;
	await host.message(ws.Talia!, buf((await talia.state(content("Talia"), nowS()))!));
	assert.equal(c.inbox.length, 0, "trame trop rapprochée jetée");
	clock += 3000;
	await host.message(ws.Talia!, buf((await talia.state(content("Talia"), nowS()))!));
	assert.equal((await chefView.receive(c.inbox.shift()!, nowS())).result, "accepte");
	ws.Iskra!.inbox.length = 0;

	// Le chef exclut Iskra : socket fermé (4001, exclu par le chef), Talia reçoit l'époque 2.
	for (const o of await chef.exclude(iskra.ed.pub, nowS())) await host.message(c, buf(o.bytes));
	chefView.setGroupKey(chef.epoch, chef.groupKey);
	assert.equal(ws.Iskra!.closed, 4001);
	host.close(ws.Iskra!); // webSocketClose arrive ensuite : sans effet
	assert.deepEqual(await talia.receive(ws.Talia!.inbox.shift()!, nowS()), { result: "cle_installee", epoch: 2 });

	// Nouvelle hibernation : le bannissement d'Iskra a survécu, elle est refusée.
	host = new RoomHost(state, () => clock);
	assert.equal(await host.join(room, await hs(iskra), new FakeSocket()), 403);

	// Talia revient (nouveau socket, même clé) : l'ancien est remplacé, elle reste admise.
	const t2 = new FakeSocket();
	assert.equal(await host.join(room, await hs(talia), t2), 101);
	assert.equal(ws.Talia!.closed, 1008);
	host.close(ws.Talia!); // fermeture de l'ancien : ne touche pas au salon
	clock += 3000;
	await host.message(t2, buf((await talia.state(content("Talia"), nowS()))!));
	assert.equal((await chefView.receive(c.inbox.shift()!, nowS())).result, "accepte");

	// Un texte ferme le socket.
	await host.message(t2, "bonjour");
	assert.equal(t2.closed, 1008);

	// Le chef part, dernier socket : le salon est oublié. Il le recrée avec `create`.
	host.close(c);
	assert.equal(host.open, false);
	assert.equal(new RoomHost(state, () => clock).open, false, "rien ne reste après le dernier socket");
	assert.equal(await host.join(room, await hs(chefView, create), new FakeSocket()), 101);
});

test("salon Cloudflare : un message d'une autre taille ferme le socket (1009)", async () => {
	const state = new FakeState();
	const host = new RoomHost(state, () => Date.now());
	const chef = await ChefSession.create({ host: "relais.example", nowS: nowS(), maxMembers: 4 });
	const cfg = await chef.roomConfig();
	const c = new FakeSocket();
	assert.equal(await host.join(hex(cfg.roomId), await hs(MemberSession.forChef(chef), { relayAuth: cfg.relayAuth, expires: cfg.expires, max: 4 }), c), 101);
	await host.message(c, new ArrayBuffer(199));
	assert.equal(c.closed, 1009);
	assert.equal(host.open, false);
});

test("Worker : /v1/relay donne la version du relais, en https seulement", async () => {
	const { default: worker } = await import("../src/worker.ts");
	const env = { ROOMS: { idFromName: () => null, get: () => ({ fetch: async () => new Response(null, { status: 500 }) }) } };
	const ok = await worker.fetch(new Request("https://relais.example.org/v1/relay"), env);
	assert.equal(ok.status, 200);
	assert.deepEqual(await ok.json(), { relay: RELAY_VERSION, protocol: 1 });
	assert.equal((await worker.fetch(new Request("http://relais.example.org/v1/relay"), env)).status, 403);
	assert.equal((await worker.fetch(new Request("https://relais.example.org/v1/relay?x"), env)).status, 404);
});
