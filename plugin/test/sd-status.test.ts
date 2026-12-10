// SPDX-License-Identifier: MPL-2.0
// État envoyé à l'extension Stream Deck : seulement les demandes, la pause et mes réponses ; jamais la santé.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EngineView } from "../src/engine.ts";
import { sdStatus } from "../src/sd-status.ts";

const A = "aaaaaaaaaaaaaaaa", B = "bbbbbbbbbbbbbbbb", C = "cccccccccccccccc";

function ally(id: string, nick: string, squad: number, extra: Partial<EngineView["allies"][number]> = {}): EngineView["allies"][number] {
	return {
		id, fingerprint: "f", ageMs: 0, nonConforme: false, nick, role: null, squad, squadWanted: null, health: 3,
		locomotion: null, paused: false, overlayOk: false, medic: null, backup: null, ...extra,
	};
}

function view(over: Partial<EngineView["me"]> = {}, allies: EngineView["allies"] = []): EngineView {
	return {
		status: "membre",
		squads: [{ index: 2, kind: "squad", name: "Bravo" }],
		me: {
			id: C, fingerprint: null, nick: "Moi", role: null, squad: 0, health: 4, locomotion: null, paused: false, overlayOk: false,
			medicReq: false, backupReq: false, answeringMedic: null, answeringBackup: null, closedBy: null,
			medicResponders: [], backupResponders: [], medicAgeMs: null, backupAgeMs: null, ...over,
		},
		allies,
	} as unknown as EngineView;
}

test("sdStatus : demandes des alliés, escouade nommée, nombre qui arrivent", () => {
	const s = sdStatus(view({}, [
		ally(A, "Lyra", 2, { medic: { sinceMs: 5000, responders: ["Ivo", "Moi"] } }),
		ally(B, "Kestrel", 0, { backup: { sinceMs: 1000, responders: [] } }),
		ally("dddddddddddddddd", "Ok", 0),
	]));
	assert.equal(s.v, 1);
	assert.equal(s.group, "membre");
	assert.deepEqual(s.reqs, [
		{ id: A, kind: "medic", nick: "Lyra", squad: "Bravo", ageMs: 5000, responders: 2 },
		{ id: B, kind: "backup", nick: "Kestrel", squad: null, ageMs: 1000, responders: 0 },
	]);
});

test("sdStatus : mes demandes, ma pause, à qui je réponds, close par qui", () => {
	const s = sdStatus(view({ paused: true, medicReq: true, medicAgeMs: 7000, medicResponders: ["Lyra"], answeringBackup: B, closedBy: { kind: "backup", nick: "Ivo" } }));
	assert.equal(s.paused, true);
	assert.deepEqual(s.my.medic, { ageMs: 7000, responders: ["Lyra"] });
	assert.equal(s.my.backup, null);
	assert.deepEqual(s.my.closed, { kind: "backup", nick: "Ivo" });
	assert.deepEqual(s.answering, { medic: null, backup: B });
});

test("sdStatus : aucune santé, posture, lien ni empreinte dans ce qui part", () => {
	const json = JSON.stringify(sdStatus(view({}, [ally(A, "Lyra", 2, { medic: { sinceMs: 1, responders: [] } })])));
	for (const k of ["health", "locomotion", "fingerprint", "link", "role", "overlay"]) assert.ok(!json.includes(k), k);
});

test("sdStatus : allié sans pseudo encore reçu → ignoré (rien à afficher)", () => {
	const s = sdStatus(view({}, [{ ...ally(A, "x", 0, { medic: { sinceMs: 1, responders: [] } }), nick: null }]));
	assert.deepEqual(s.reqs, []);
});
