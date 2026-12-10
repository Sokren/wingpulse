// SPDX-License-Identifier: MPL-2.0
// Liste blanche des données de l'appli (architecture §7, test 2) et contrôle des droits au démarrage.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAccess } from "../src/access.ts";
import { snapshotFromState } from "../src/app-state.ts";

const base = {
	vitals: [{ id: "health", available: true, percent: 73.4, level: "ok" }, { id: "oxygen", available: true, percent: 12 }],
	character: { available: true, locomotion: "on_foot", condition: "downed", vitals: [] },
};

test("liste blanche : lieu, mission, voyants de combat et argent n'entrent jamais", () => {
	const dirty = {
		...base,
		character: { ...base.character, location: "Lorville", zone: "Hurston", crimeStat: 3, mission: "Livraison", nickname: "VraiPseudo" },
		shipStatus: { annunciators: [{ id: "misl", on: true }, { id: "hit", on: true }], instruments: [{ id: "hull", percent: 40 }] },
		vitals: [...base.vitals, { id: "uec_balance", available: true, amount: 15001986 }, { id: "altitude", available: true, percent: 50 }],
	};
	const clean = snapshotFromState(base);
	assert.deepEqual(snapshotFromState(dirty), clean);
	assert.deepEqual(clean, { healthPercent: 73.4, locomotion: "on_foot", condition: "downed" });
	assert.deepEqual(Object.keys(clean!).sort(), ["condition", "healthPercent", "locomotion"]);
});

test("valeurs inattendues : rien de deviné", () => {
	assert.deepEqual(snapshotFromState({ character: { locomotion: "flying", condition: "zombie" } }), { healthPercent: null, locomotion: "unknown" });
	assert.deepEqual(snapshotFromState({ vitals: [{ id: "health", available: false, percent: 50 }] }), { healthPercent: null, locomotion: "unknown" });
	assert.equal(snapshotFromState(null), null);
	assert.equal(snapshotFromState([1, 2]), null);
	assert.equal(snapshotFromState({ vitals: [{ id: "health", available: true, percent: 140 }] })!.healthPercent, 100);
});

test("droits : lecture seule et rien de plus", () => {
	const ok = { kind: "plugin", level: "read", can: { "read.character": true, "read.events": true, "read.ship": false } };
	assert.equal(checkAccess(ok), null);
	assert.match(checkAccess({ ...ok, level: "pilot" })!, /seul « read »/);
	assert.match(checkAccess({ ...ok, kind: "main" })!, /comme plugin/);
	assert.match(checkAccess({ ...ok, can: { "read.character": true } })!, /manquant : read.events/);
	assert.match(checkAccess({ ...ok, can: { ...ok.can, "read.ship": true } })!, /en trop.*read.ship/);
	assert.match(checkAccess({ ...ok, can: { ...ok.can, "actions.dangerous": true } })!, /en trop/);
	assert.ok(checkAccess("x"));
});
