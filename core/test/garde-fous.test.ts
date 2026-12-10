// SPDX-License-Identifier: MPL-2.0
// Ce que les vecteurs ne couvrent pas : refus à l'émission, sauvegarde du salon (Hibernation), seq du relais.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type KeyPair, type StateContent, MAX_TEMP_BANNED, Op, Relay, buildOrder, hex, encodeState, generateSigningKey, joinProof, joinSigData, randomBytes, roomKeys, sign,
} from "../src/index.ts";

const base: StateContent = {
	health: 4, locomotion: "seated", paused: false, role: 1, overlayOk: false, medicReq: 0, backupReq: 0,
	ackMedic: null, ackBackup: null, nick: "Talia", backupTtlMin: 0,
};

test("émission : un contenu hors liste blanche est refusé avant d'être chiffré", () => {
	assert.equal(encodeState(base).length, 64);
	for (const bad of [
		{ health: 6 }, { role: 12 }, { nick: "<img>" }, { nick: "" }, { nick: "ABCDEFGHIJKLMNOPQ" }, { backupTtlMin: 61 },
		{ paused: true }, // pause avec vitaux partagés
		{ health: 1, locomotion: "downed" }, // au sol = santé 0
		{ paused: true, health: 0, locomotion: "on_foot" }, // en pause, seule « au sol » reste visible
		{ ackMedic: { target: new Uint8Array(8), req: 1 } }, // cible nulle
	] as Partial<StateContent>[]) assert.throws(() => encodeState({ ...base, ...bad }), JSON.stringify(bad));
	assert.equal(encodeState({ ...base, paused: true, health: 0, locomotion: null }).length, 64); // la mort reste visible
	assert.equal(encodeState({ ...base, paused: true, health: 0, locomotion: "downed" }).length, 64); // au sol aussi
	assert.equal(encodeState({ ...base, health: 0, locomotion: "downed" }).length, 64);
});

test("relais : la sauvegarde du salon garde les bannis et le seq du chef", async () => {
	const chef = await generateSigningKey();
	const iskra = await generateSigningKey();
	const rk = await roomKeys(randomBytes(16));
	const cfg = { roomId: rk.roomId, relayAuth: rk.relayAuth, chefEd: chef.pub, expires: 2_000_000_000, maxMembers: 4 };
	const now = 1_800_000_000;
	const r1 = new Relay(cfg);
	assert.equal((await r1.join(chef.pub, now, await joinProof(rk.relayAuth, rk.roomId, chef.pub, now), await sign(chef, joinSigData(rk.roomId, chef.pub, now)), now)).action, "accepter");
	assert.equal((await r1.join(iskra.pub, now, await joinProof(rk.relayAuth, rk.roomId, iskra.pub, now), await sign(iskra, joinSigData(rk.roomId, iskra.pub, now)), now)).action, "accepter");
	const order = await buildOrder({ signer: chef, seq: 7, t: now }, Op.Exclude, iskra.pub);
	assert.equal((await r1.receive(chef.pub, order, now * 1000)).action, "executer");

	const r2 = new Relay(cfg, JSON.parse(JSON.stringify(r1.snapshot())));
	const back = await r2.join(iskra.pub, now, await joinProof(rk.relayAuth, rk.roomId, iskra.pub, now), await sign(iskra, joinSigData(rk.roomId, iskra.pub, now)), now);
	assert.deepEqual(back, { action: "refuser", reason: "clé bannie" });
	assert.equal((await r2.receive(chef.pub, order, now * 1000 + 1000)).action, "jeter"); // rejeu après restauration
});

test("relais : le chef ne peut pas s'exclure lui-même", async () => {
	const chef = await generateSigningKey();
	const rk = await roomKeys(randomBytes(16));
	const now = 1_800_000_000;
	const r = new Relay({ roomId: rk.roomId, relayAuth: rk.relayAuth, chefEd: chef.pub, expires: 2_000_000_000, maxMembers: 4 });
	await r.join(chef.pub, now, await joinProof(rk.relayAuth, rk.roomId, chef.pub, now), await sign(chef, joinSigData(rk.roomId, chef.pub, now)), now);
	const order = await buildOrder({ signer: chef, seq: 1, t: now }, Op.Exclude, chef.pub);
	assert.equal((await r.receive(chef.pub, order, now * 1000)).action, "jeter");
});

test("relais : un membre ne peut pas prendre la place du chef avec sa propre signature", async () => {
	const chef = await generateSigningKey();
	const intrus = await generateSigningKey();
	const rk = await roomKeys(randomBytes(16));
	const now = 1_800_000_000;
	const r = new Relay({ roomId: rk.roomId, relayAuth: rk.relayAuth, chefEd: chef.pub, expires: 2_000_000_000, maxMembers: 4 });
	// L'intrus connaît le lien (donc relayAuth) : la preuve est valide, la clé du chef est annoncée, la signature est la sienne.
	const proof = await joinProof(rk.relayAuth, rk.roomId, chef.pub, now);
	const forged = await sign(intrus, joinSigData(rk.roomId, chef.pub, now));
	assert.deepEqual(await r.join(chef.pub, now, proof, forged, now), { action: "refuser", reason: "signature de jonction invalide" });
	// Le vrai chef, avec sa signature, passe.
	const real = await sign(chef, joinSigData(rk.roomId, chef.pub, now));
	assert.equal((await r.join(chef.pub, now, proof, real, now)).action, "accepter");
});

// Trame d'état minimale : seuls la version, le type et `sender_pub` comptent pour le relais (le reste n'est pas lu).
const trameEtat = (pub: Uint8Array): Uint8Array => {
	const m = new Uint8Array(200);
	m[0] = 1; // version
	m[1] = 1; // état
	m.set(pub, 4);
	return m;
};

async function groupAvecMembreAdmis() {
	const chef = await generateSigningKey();
	const iskra = await generateSigningKey();
	const rk = await roomKeys(randomBytes(16));
	const now = 1_800_000_000;
	const r = new Relay({ roomId: rk.roomId, relayAuth: rk.relayAuth, chefEd: chef.pub, expires: 2_000_000_000, maxMembers: 4 });
	const join = async (kp: KeyPair) =>
		r.join(kp.pub, now, await joinProof(rk.relayAuth, rk.roomId, kp.pub, now), await sign(kp, joinSigData(rk.roomId, kp.pub, now)), now);
	await join(chef);
	await join(iskra);
	const admit = await buildOrder({ signer: chef, seq: 1, t: now }, Op.Admit, iskra.pub);
	assert.equal((await r.receive(chef.pub, admit, now * 1000)).action, "executer");
	return { r, iskra, join, now, cfg: { roomId: rk.roomId, relayAuth: rk.relayAuth, chefEd: chef.pub, expires: 2_000_000_000, maxMembers: 4 } };
}

test("relais : une reconnexion ne remet pas la cadence à zéro (audit, point 4)", async () => {
	const { r, iskra, join, now } = await groupAvecMembreAdmis();
	assert.equal((await r.receive(iskra.pub, trameEtat(iskra.pub), now * 1000)).action, "diffuser");
	assert.equal((await r.receive(iskra.pub, trameEtat(iskra.pub), now * 1000 + 1000)).action, "jeter"); // faute 1
	r.disconnect(iskra.pub);
	assert.deepEqual(await join(iskra), { action: "accepter", state: "admis" }); // une coupure ne fait pas perdre l'admission
	// Nouveau socket, même clé : la trame reste trop rapprochée de la dernière diffusée (faute 2, pas 1).
	assert.equal((await r.receive(iskra.pub, trameEtat(iskra.pub), now * 1000 + 1500)).action, "jeter");
	assert.equal((await r.receive(iskra.pub, trameEtat(iskra.pub), now * 1000 + 1600)).action, "jeter"); // faute 3
	assert.equal((await r.receive(iskra.pub, trameEtat(iskra.pub), now * 1000 + 1700)).action, "fermer"); // faute 4 : bannie 10 min
});

test("relais : un départ volontaire oublie le membre, une coupure non (audit, point 3)", async () => {
	const coupure = await groupAvecMembreAdmis();
	coupure.r.disconnect(coupure.iskra.pub);
	assert.deepEqual(await coupure.join(coupure.iskra), { action: "accepter", state: "admis" });

	const depart = await groupAvecMembreAdmis();
	depart.r.leave(depart.iskra.pub); // fermeture 1000 : « Quitter le groupe »
	assert.deepEqual(await depart.join(depart.iskra), { action: "accepter", state: "attente" }); // revient par la salle d'attente
});

test("relais : les bannis temporaires restent bornés, le plus anciennement banni sort d'abord", async () => {
	const { r, iskra, now, cfg } = await groupAvecMembreAdmis();
	const snap = JSON.parse(JSON.stringify(r.snapshot())) as { -readonly [K in keyof ReturnType<Relay["snapshot"]>]: ReturnType<Relay["snapshot"]>[K] };
	const far = now + 10_000;
	snap.tempBanned = Array.from({ length: MAX_TEMP_BANNED }, (_, i) => [`0${i.toString(16).padStart(63, "0")}`, far + i] as [string, number]);
	const k = hex(iskra.pub);
	snap.cadence = [{ pub: k, lastStateMs: now * 1000, strikes: 3 }];
	const r2 = new Relay(cfg, snap);
	assert.equal((await r2.receive(iskra.pub, trameEtat(iskra.pub), now * 1000 + 100)).action, "fermer"); // quatrième faute
	const back = r2.snapshot().tempBanned;
	assert.equal(back.length, MAX_TEMP_BANNED); // toujours borné
	assert.ok(back.some(([x]) => x === k), "la nouvelle sanction est gardée");
	assert.ok(!back.some(([x]) => x === `0${"0".repeat(63)}`), "le plus anciennement banni est sorti");
});

test("relais : la part du salon, au pire, tient dans une pièce jointe de 16 Ko (Cloudflare)", () => {
	// Pire cas : 100 bannis (plafond du salon), 24 bannis temporaires, 25 admis, 25 cadences, 25 sockets.
	const hex64 = (i: number) => i.toString(16).padStart(64, "a");
	const room = {
		v: 1, roomId: "a".repeat(32), relayAuth: "b".repeat(64), chefEd: "c".repeat(64), expires: 1_800_000_000, maxMembers: 24,
		chefSeq: 1_000_000, banned: Array.from({ length: 100 }, (_, i) => hex64(i)),
		tempBanned: Array.from({ length: MAX_TEMP_BANNED }, (_, i) => [hex64(i + 200), 1_800_000_600] as [string, number]),
		everAdmitted: Array.from({ length: 25 }, (_, i) => hex64(i + 300)),
		cadence: Array.from({ length: 25 }, (_, i) => ({ pub: hex64(i + 300), lastStateMs: 1_800_000_000_000, strikes: 3 })),
	};
	const socket = { pub: hex64(0), state: "admis", lastHelloMs: 1_800_000_000_000 };
	const bytes = Buffer.byteLength(JSON.stringify({ room, me: socket }));
	assert.ok(bytes < 16 * 1024, `pièce jointe de ${bytes} octets`);
});
