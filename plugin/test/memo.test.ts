// SPDX-License-Identifier: MPL-2.0
// Dernier relais saisi : gardé dans le dossier de données du plugin, prérempli au lancement suivant ; fichier abîmé ignoré.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startRelayServer } from "../../relay/node/src/server.ts";
import { GroupEngine } from "../src/engine.ts";
import { EMPTY_MEMO, readMemo, writeMemo } from "../src/memo.ts";
import { STREAM_DEFAULTS } from "../src/overlay.ts";

test("memo.json : écrit, relu ; absent, abîmé ou adresse invalide → rien", () => {
	const dir = mkdtempSync(join(tmpdir(), "wp-memo-"));
	try {
		assert.deepEqual(readMemo(dir), { nick: null, role: null, lastHost: null, lastOrg: null, updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS });
		assert.deepEqual(readMemo(undefined), { nick: null, role: null, lastHost: null, lastOrg: null, updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS });
		writeMemo(dir, { nick: "Vortex", role: 5, lastHost: "relais.mon-org.example", lastOrg: "Slipper-Star", updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS });
		assert.deepEqual(readMemo(dir), { nick: "Vortex", role: 5, lastHost: "relais.mon-org.example", lastOrg: "Slipper-Star", updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS });
		assert.deepEqual(JSON.parse(readFileSync(join(dir, "memo.json"), "utf8")), { nick: "Vortex", role: 5, lastHost: "relais.mon-org.example", lastOrg: "Slipper-Star", updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS });
		writeMemo(dir, { nick: null, role: null, lastHost: "relais.mon-org.example", lastOrg: null, updateAuto: false, squads: [], templates: [], stream: STREAM_DEFAULTS });
		assert.equal(readMemo(dir).updateAuto, false, "vérification automatique coupée : gardé");
		for (const bad of ["{", "[]", '{"lastHost":"<b>x</b>"}', '{"lastHost":42}', '{"nick":"<img>","role":99}', '{"lastHost":"' + "a".repeat(5000) + '"}']) {
			writeFileSync(join(dir, "memo.json"), bad);
			assert.deepEqual(readMemo(dir), { nick: null, role: null, lastHost: null, lastOrg: null, updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS }, bad.slice(0, 30));
		}
		writeMemo(dir, { nick: "<b>", role: 12, lastHost: "javascript:alert(1)", lastOrg: "<b>x</b>", updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS });
		assert.deepEqual(readMemo(dir), { nick: null, role: null, lastHost: null, lastOrg: null, updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS });
		writeMemo(join(dir, "absent", "x"), { nick: null, role: null, lastHost: "a.example", lastOrg: null, updateAuto: true, squads: [], templates: [], stream: STREAM_DEFAULTS }); // dossier absent : pas d'erreur
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("moteur : relais prérempli, enregistré seulement après une création réussie", { timeout: 20_000 }, async () => {
	const relay = await startRelayServer({ host: "127.0.0.1", port: 0 });
	const saved: string[] = [];
	const e = new GroupEngine({ allowLoopbackPlaintext: true, lastHost: "ancien.example", onLastHost: (h) => saved.push(h) });
	try {
		assert.equal(e.view().lastHost, "ancien.example");
		await assert.rejects(e.createGroup({ host: "pas une adresse", maxMembers: 4 }));
		assert.deepEqual(saved, []);
		const host = `127.0.0.1:${relay.port}`;
		await e.createGroup({ host, maxMembers: 4 });
		assert.deepEqual(saved, [host]);
		assert.equal(e.view().lastHost, host);
	} finally {
		await e.leave();
		await relay.close();
	}
});

test("moteur : pseudo, rôle et orga enregistrés à chaque changement, repris au lancement", { timeout: 20_000 }, async () => {
	const relay = await startRelayServer({ host: "127.0.0.1", port: 0 });
	const profiles: unknown[] = [];
	const orgs: string[] = [];
	const e = new GroupEngine({ allowLoopbackPlaintext: true, profile: { nick: "Vortex", role: 0 }, onProfile: (p) => profiles.push(p), lastOrg: "Slipper-Star", onLastOrg: (o) => orgs.push(o) });
	try {
		assert.deepEqual([e.view().me.nick, e.view().me.role, e.view().lastOrg], ["Vortex", 0, "Slipper-Star"]);
		e.setProfile({ nick: "Vortex", role: 0 });
		assert.deepEqual(profiles, [], "inchangé : rien écrit");
		e.setProfile({ nick: "Vortex2", role: 5 });
		assert.deepEqual(profiles, [{ nick: "Vortex2", role: 5 }]);
		assert.throws(() => e.setProfile({ nick: "<b>", role: null }));
		await e.createGroup({ host: `127.0.0.1:${relay.port}`, maxMembers: 4, org: "Slipper-Star" });
		assert.deepEqual(orgs, [], "même orga : rien écrit");
		e.setOrg("Raclette");
		assert.deepEqual(orgs, ["Raclette"], "orga renommée : gardée");
		assert.equal(e.view().lastOrg, "Raclette");
	} finally {
		await e.leave();
		await relay.close();
	}
});

test("escouades préparées : gardées, nettoyées, reprises à la création ; hors groupe, chacun prépare les siennes", { timeout: 20_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "wp-memo-"));
	const relay = await startRelayServer({ host: "127.0.0.1", port: 0 });
	try {
		writeMemo(dir, { nick: null, role: null, lastHost: null, lastOrg: null, updateAuto: true, squads: [{ index: 2, kind: "raid", name: "Phoenix" }], templates: [], stream: STREAM_DEFAULTS });
		assert.deepEqual(readMemo(dir).squads, [{ index: 2, kind: "raid", name: "Phoenix" }]);
		writeFileSync(join(dir, "memo.json"), JSON.stringify({ squads: [{ index: 7, kind: "raid", name: "" }, { index: 1, kind: "x", name: "" }, { index: 3, kind: "group", name: "<b>" }, { index: 4, kind: "squadron", name: "Lynx" }, { index: 4, kind: "raid", name: "Bis" }] }));
		assert.deepEqual(readMemo(dir).squads, [{ index: 4, kind: "squadron", name: "Lynx" }], "seules les escouades valides, sans doublon");

		const saved: unknown[] = [];
		const e = new GroupEngine({ allowLoopbackPlaintext: true, squads: [{ index: 2, kind: "raid", name: "Phoenix" }], onSquads: (q) => saved.push(q) });
		assert.deepEqual(e.view().prepared, [{ index: 2, kind: "raid", name: "Phoenix" }]);
		assert.deepEqual(e.view().squads, [], "hors groupe : aucune escouade en cours");
		e.setSquad(5, { kind: "squadron", name: "Lynx" });
		assert.deepEqual(saved.at(-1), [{ index: 2, kind: "raid", name: "Phoenix" }, { index: 5, kind: "squadron", name: "Lynx" }]);
		await e.createGroup({ host: `127.0.0.1:${relay.port}`, maxMembers: 4, org: "Slipper-Star" });
		assert.deepEqual(e.view().squads.map((q) => q.index), [2, 5], "reprises à la création");
		assert.equal(e.view().me.squad, 2, "le créateur rejoint la première escouade");
		e.setSquad(2, null);
		assert.deepEqual(e.view().squads.map((q) => q.index), [5]);
		assert.equal(e.view().me.squad, 5, "son escouade supprimée : il passe dans la première qui reste");
		assert.deepEqual(saved.at(-1), [{ index: 5, kind: "squadron", name: "Lynx" }], "le chef modifie aussi la préparation");
		await e.leave();
		assert.deepEqual(e.view().prepared, [{ index: 5, kind: "squadron", name: "Lynx" }], "gardées après le départ");
	} finally {
		await relay.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("modèles : enregistrer, reprendre, exporter, importer, supprimer ; texte piégé refusé", { timeout: 20_000 }, async () => {
	const { exportTemplate, importTemplate } = await import("../src/templates.ts");
	const saved: unknown[] = [];
	const orgs: string[] = [];
	const e = new GroupEngine({ allowLoopbackPlaintext: true, onTemplates: (t) => saved.push(t), onLastOrg: (o) => orgs.push(o) });
	e.setSquad(1, { kind: "raid", name: "Phoenix" });
	e.setSquad(3, { kind: "squadron", name: "" });
	e.saveTemplate("Soiree mardi", "Slipper-Star");
	assert.deepEqual(e.view().templates, [{ name: "Soiree mardi", org: "Slipper-Star", squads: [{ index: 1, kind: "raid", name: "Phoenix" }, { index: 3, kind: "squadron", name: "" }] }]);
	assert.equal(saved.length, 1);
	const text = exportTemplate(e.view().templates[0]!);
	e.setSquad(1, null);
	e.setSquad(3, null);
	e.deleteTemplate("Soiree mardi");
	assert.deepEqual(e.view().templates, []);
	e.importTemplate(text);
	e.useTemplate("Soiree mardi");
	assert.deepEqual(e.view().prepared.map((q) => q.index), [1, 3]);
	assert.deepEqual(orgs, ["Slipper-Star"]);
	assert.equal(e.view().lastOrg, "Slipper-Star");
	for (const bad of [
		"pas du json",
		"[]",
		'{"wingpulse":"modele","v":2,"name":"X"}',
		'{"wingpulse":"modele","v":1,"name":"<b>x"}',
		'{"wingpulse":"modele","v":1,"name":"X","link":"wingpulse://piege"}',
		'{"wingpulse":"modele","v":1,"name":"X","org":"<img>"}',
		'{"wingpulse":"modele","v":1,"name":"X","squads":[{"index":9,"kind":"raid","name":""}]}',
		"x".repeat(2001),
	]) assert.throws(() => importTemplate(bad), Error, bad.slice(0, 40));
	assert.throws(() => e.saveTemplate("", null), /nom de modèle invalide/);
	for (let i = 0; i < 9; i++) e.saveTemplate("M" + i, null);
	assert.throws(() => e.saveTemplate("Onzieme", null), /10 modèles au plus/);
	e.saveTemplate("M0", "Autre"); // même nom : remplacé, pas compté en plus
	assert.equal(e.view().templates.length, 10);
	const dir = mkdtempSync(join(tmpdir(), "wp-memo-"));
	try {
		writeMemo(dir, { nick: null, role: null, lastHost: null, lastOrg: null, updateAuto: true, squads: [], templates: e.view().templates, stream: STREAM_DEFAULTS });
		assert.deepEqual(readMemo(dir).templates, e.view().templates);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("le réglage de l'overlay survit à un redémarrage ; absent → défauts", () => {
	const dir = mkdtempSync(join(tmpdir(), "wp-memo-"));
	try {
		const stream = { ...STREAM_DEFAULTS, on: true, port: 9100, delay: 0, style: "c" as const, bg: false, scale: 150 as const };
		writeMemo(dir, { ...EMPTY_MEMO, stream });
		assert.deepEqual(readMemo(dir).stream, stream);
		writeFileSync(join(dir, "memo.json"), '{"nick":"Vortex"}');
		assert.deepEqual(readMemo(dir).stream, STREAM_DEFAULTS);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
