// SPDX-License-Identifier: MPL-2.0
// Une op complète en mémoire, sans réseau : chef, 3 membres et le relais de core/, reliés par une fausse file.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Bytes, type RelayAction, type StateContent, ChefSession, MemberSession, Relay, RequestBoard, hex, memberId,
} from "../src/index.ts";

const T = 1_800_000_000;

function content(nick: string, extra: Partial<StateContent> = {}): StateContent {
	return { health: 4, locomotion: "seated", paused: false, role: 1, overlayOk: false, medicReq: 0, backupReq: 0, ackMedic: null, ackBackup: null, nick, backupTtlMin: 0, ...extra };
}

test("op complète : admission, états, renfort, exclusion, retour de l'exclu", async () => {
	const chef = await ChefSession.create({ host: "relais.example", nowS: T, maxMembers: 4 });
	const relay = new Relay(await chef.roomConfig());
	// Le chef lit les trames des membres avec la même logique qu'un membre.
	const chefView = MemberSession.forChef(chef);

	const clients = new Map<string, MemberSession>();
	const inbox = new Map<string, Bytes[]>();
	const deliver = (act: RelayAction, m: Bytes) => {
		if (act.action === "diffuser" || act.action === "transmettre") for (const to of act.to) inbox.get(hex(to))?.push(m);
	};
	const send = async (from: Bytes, m: Bytes, ms: number) => {
		const a = await relay.receive(from, m, ms);
		deliver(a, m);
		return a;
	};

	// Le chef crée le salon.
	inbox.set(hex(chef.ed.pub), []);
	const jc = await chefView.joinParams(T);
	assert.deepEqual(await relay.join(jc.pub, jc.t, jc.proof, jc.sig, T), { action: "accepter", state: "admis" });

	// Trois joueurs collent le lien, se joignent et se présentent.
	for (const nick of ["Talia", "Iskra", "Orin"]) {
		const m = await MemberSession.fromLink(chef.link);
		clients.set(nick, m);
		inbox.set(hex(m.ed.pub), []);
		const j = await m.joinParams(T);
		assert.deepEqual(await relay.join(j.pub, j.t, j.proof, j.sig, T), { action: "accepter", state: "attente" });
		assert.equal((await send(m.ed.pub, await m.hello({ nick, role: 4 }, T), T * 1000)).action, "transmettre");
	}
	const { ChefInbox } = await import("../src/index.ts");
	const box = new ChefInbox(chef.x);
	for (const raw of inbox.get(hex(chef.ed.pub))!.splice(0)) {
		const h = await box.receive(raw, T);
		assert.equal(h.result, "accepte");
		if (h.result !== "accepte") continue;
		for (const out of await chef.admit({ pub: h.senderPub, x: h.memberX }, T)) assert.notEqual((await send(chef.ed.pub, out.bytes, T * 1000)).action, "jeter");
	}
	for (const [nick, m] of clients) {
		const got = await Promise.all(inbox.get(hex(m.ed.pub))!.splice(0).map((b) => m.receive(b, T)));
		assert.deepEqual(got, [{ result: "cle_installee", epoch: 1 }], nick);
	}

	// Talia demande du renfort ; Orin répond « J'arrive ». Le chef fixe 5 min.
	const board = new RequestBoard();
	let ms = T * 1000 + 3000;
	const talia = clients.get("Talia")!;
	const orin = clients.get("Orin")!;
	const taliaId = await memberId(talia.ed.pub);
	await send(talia.ed.pub, (await talia.state(content("Talia", { backupReq: 1 }), T + 3))!, ms);
	await send(orin.ed.pub, (await orin.state(content("Orin", { ackBackup: { target: taliaId, req: 1 } }), T + 3))!, ms);
	const chefFrame = (await chefView.state(content("Vortex", { backupTtlMin: 5 }), T + 3))!;
	await send(chef.ed.pub, chefFrame, ms);
	const iskra = clients.get("Iskra")!;
	for (const raw of inbox.get(hex(iskra.ed.pub))!.splice(0)) {
		const r = await iskra.receive(raw, T + 3);
		assert.equal(r.result, "accepte", JSON.stringify(r));
		if (r.result === "accepte") board.observe(hex(await memberId(r.senderPub)), r.content, hex(r.senderPub) === hex(chef.ed.pub), ms);
	}
	assert.equal(board.backupTtlMin, 5);
	const open = board.backup(ms);
	assert.equal(open.length, 1);
	assert.equal(open[0]!.from, hex(taliaId));
	assert.deepEqual(open[0]!.responders, [hex(await memberId(orin.ed.pub))]);
	assert.equal(board.backup(ms + 5 * 60_000).length, 0, "le renfort s'efface après la durée du chef");

	// Le chef exclut Iskra : coupure au relais, nouvelle clé pour Talia et Orin seulement.
	for (const m of [talia, orin]) inbox.get(hex(m.ed.pub))!.length = 0; // trames de la phase précédente, déjà vues
	ms += 3000;
	const outs = await chef.exclude(iskra.ed.pub, T + 6);
	const first = await send(chef.ed.pub, outs[0]!.bytes, ms);
	assert.deepEqual(first.action === "executer" && first.op, "exclure");
	for (const o of outs.slice(1)) assert.equal((await send(chef.ed.pub, o.bytes, ms)).action, "transmettre");
	chefView.setGroupKey(chef.epoch, chef.groupKey);
	inbox.get(hex(iskra.ed.pub))!.length = 0;
	for (const m of [talia, orin]) for (const raw of inbox.get(hex(m.ed.pub))!.splice(0)) assert.deepEqual(await m.receive(raw, T + 6), { result: "cle_installee", epoch: 2 });

	// Talia émet à l'époque 2 : Orin la lit, Iskra ne reçoit rien.
	ms += 3000;
	await send(talia.ed.pub, (await talia.state(content("Talia"), T + 9))!, ms);
	assert.equal(inbox.get(hex(iskra.ed.pub))!.length, 0);
	const fromTalia = await orin.receive(inbox.get(hex(orin.ed.pub))!.splice(0)[0]!, T + 9);
	assert.equal(fromTalia.result, "accepte");

	// Iskra revient avec la même clé : refusée. Avec de nouvelles clés : salle d'attente, et rien à lire.
	const ji = await iskra.joinParams(T + 10);
	assert.deepEqual(await relay.join(ji.pub, ji.t, ji.proof, ji.sig, T + 10), { action: "refuser", reason: "clé bannie" });
	const iskra2 = await MemberSession.fromLink(chef.link);
	const j2 = await iskra2.joinParams(T + 10);
	assert.deepEqual(await relay.join(j2.pub, j2.t, j2.proof, j2.sig, T + 10), { action: "accepter", state: "attente" });
	inbox.set(hex(iskra2.ed.pub), []);
	ms += 3000;
	await send(talia.ed.pub, (await talia.state(content("Talia"), T + 12))!, ms);
	assert.equal(inbox.get(hex(iskra2.ed.pub))!.length, 0, "la salle d'attente ne reçoit rien");
});

test("membre resté sur une époque dépassée : le chef lui remet la clé, une fois par 10 s", async () => {
	const chef = await ChefSession.create({ host: "relais.example", nowS: T, maxMembers: 4 });
	const a = await MemberSession.fromLink(chef.link);
	const b = await MemberSession.fromLink(chef.link);
	await chef.admit({ pub: a.ed.pub, x: a.x.pub }, T);
	await chef.admit({ pub: b.ed.pub, x: b.x.pub }, T);
	await chef.exclude(b.ed.pub, T + 1);
	const first = await chef.rewrapIfStale(a.ed.pub, 1, T + 2);
	assert.equal(first.length, 1);
	assert.deepEqual(await a.receive(first[0]!.bytes, T + 2), { result: "cle_installee", epoch: 2 });
	assert.equal((await chef.rewrapIfStale(a.ed.pub, 1, T + 5)).length, 0, "pas deux fois en 10 s");
	assert.equal((await chef.rewrapIfStale(b.ed.pub, 1, T + 20)).length, 0, "jamais pour un exclu");
	assert.equal((await chef.rewrapIfStale(a.ed.pub, 2, T + 30)).length, 0, "pas si l'époque est à jour");
});
