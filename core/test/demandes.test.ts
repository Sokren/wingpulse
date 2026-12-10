// SPDX-License-Identifier: MPL-2.0
// Brouillon 4 : « Soigné » / « Je suis là » closent une demande pour tous ; elle ne revient pas tant que le demandeur
// répète ce numéro ; une nouvelle demande s'affiche normalement. Nom du groupe : trames du chef seulement.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type StateContent, RequestBoard, decodeState, encodeState, fromHex, hex } from "../src/index.ts";

const ORIN = "0101010101010101", ISKRA = "0202020202020202";
const base: StateContent = {
	health: 4, locomotion: "seated", paused: false, role: null, overlayOk: false, medicReq: 0, backupReq: 0,
	ackMedic: null, ackBackup: null, nick: "X", backupTtlMin: 0,
};

test("clôture par le répondant : retirée chez tous, pas de retour, nouvelle demande visible", () => {
	const b = new RequestBoard();
	b.observe(ORIN, { ...base, medicReq: 7 }, false, 0);
	b.observe(ISKRA, { ...base, ackMedic: { target: fromHex(ORIN), req: 7 } }, false, 1000);
	assert.deepEqual(b.medic().map((r) => [r.from, r.req, r.responders]), [[ORIN, 7, [ISKRA]]]);
	b.observe(ISKRA, { ...base, ackMedic: { target: fromHex(ORIN), req: 7, done: true } }, false, 2000);
	assert.deepEqual(b.medic(), []);
	b.observe(ORIN, { ...base, medicReq: 7 }, false, 3000); // le demandeur répète encore : reste close
	assert.deepEqual(b.medic(), []);
	b.observe(ISKRA, { ...base, ackMedic: { target: fromHex(ORIN), req: 6, done: true } }, false, 3500); // ancien numéro : sans effet
	b.observe(ORIN, { ...base, medicReq: 8 }, false, 4000); // nouvelle demande
	assert.deepEqual(b.medic().map((r) => r.req), [8]);
});

test("clôture locale (ce client) et renfort", () => {
	const b = new RequestBoard();
	b.observe(ORIN, { ...base, backupReq: 3 }, false, 0);
	b.close("backup", ORIN, 3);
	assert.deepEqual(b.backup(1000), []);
	b.observe(ORIN, { ...base, backupReq: 3 }, false, 3000);
	assert.deepEqual(b.backup(3000), []);
	b.observe(ORIN, { ...base, backupReq: 0 }, false, 6000);
	b.observe(ORIN, { ...base, backupReq: 3 }, false, 9000); // numéro réutilisé après une fin : nouvelle demande
	assert.deepEqual(b.backup(9000).map((r) => r.req), [3]);
});

test("aller-retour du contenu : clôture, orga, escouades, rangement", () => {
	const chef = { ...base, backupTtlMin: 10, squad: 2, announce: { type: "squad", index: 2, label: { kind: "raid", name: "Phoenix-2" } }, ackBackup: { target: fromHex(ISKRA), req: 2, done: true } } as const;
	const d = decodeState(encodeState(chef), true);
	assert.ok(d.ok);
	assert.deepEqual(d.value.announce, { type: "squad", index: 2, label: { kind: "raid", name: "Phoenix-2" } });
	assert.equal(d.value.squad, 2);
	assert.equal(d.value.ackBackup?.done, true);
	assert.equal(hex(d.value.ackBackup!.target), ISKRA);
	const back = (a: NonNullable<StateContent["announce"]>) => {
		const r = decodeState(encodeState({ ...base, backupTtlMin: 10, announce: a }), true);
		assert.ok(r.ok);
		return r.value.announce;
	};
	assert.deepEqual(back({ type: "org", name: "Slipper-Star" }), { type: "org", name: "Slipper-Star" });
	assert.deepEqual(back({ type: "squad", index: 6, label: null }), { type: "squad", index: 6, label: null });
	assert.deepEqual(back({ type: "squad", index: 1, label: { kind: "squadron", name: "" } }), { type: "squad", index: 1, label: { kind: "squadron", name: "" } });
	const a = back({ type: "assign", squad: 3, target: fromHex(ISKRA) });
	assert.ok(a?.type === "assign" && a.squad === 3 && hex(a.target) === ISKRA);
	assert.throws(() => encodeState({ ...base, announce: { type: "org", name: "A" } }), /hors des trames du chef/);
	assert.throws(() => encodeState({ ...base, backupTtlMin: 10, announce: { type: "org", name: "" } }), /orga invalide/);
	assert.throws(() => encodeState({ ...base, backupTtlMin: 10, announce: { type: "squad", index: 7, label: null } }), /escouade invalide/);
	assert.throws(() => encodeState({ ...base, backupTtlMin: 10, announce: { type: "assign", squad: 1, target: new Uint8Array(8) } }), /rangement invalide/);
	assert.throws(() => encodeState({ ...base, squad: 7 }), /escouade hors bornes/);
	assert.equal(decodeState(encodeState(chef), false).ok, false); // lu comme une trame de membre : refusée
});

test("répondants dans l'ordre d'arrivée : leurs trames répétées ne les font pas changer de place", () => {
	const b = new RequestBoard();
	const VESH = "0303030303030303";
	const ack = { ...base, ackMedic: { target: fromHex(ORIN), req: 7 } };
	b.observe(ORIN, { ...base, medicReq: 7 }, false, 0);
	b.observe(ISKRA, ack, false, 1000);
	b.observe(VESH, ack, false, 1500);
	b.observe(ISKRA, ack, false, 4000); // trame suivante d'Iskra, toujours en route
	assert.deepEqual(b.medic()[0]?.responders, [ISKRA, VESH]);
	b.observe(ISKRA, base, false, 7000); // Iskra n'y va plus
	b.observe(ISKRA, ack, false, 10000); // puis y retourne : à la fin
	assert.deepEqual(b.medic()[0]?.responders, [VESH, ISKRA]);
});
