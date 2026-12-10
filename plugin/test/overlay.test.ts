// SPDX-License-Identifier: MPL-2.0
// Overlay de stream : quelles lignes sortent de la vue du moteur, et le retard.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AllyView, EngineView } from "../src/engine.ts";
import { OverlayHistory, type OverlayRow, STREAM_DEFAULTS, cleanStream, mergeStream, overlayRows } from "../src/overlay.ts";

type MeView = EngineView["me"];
function ally(p: Partial<AllyView>): AllyView {
	return {
		id: "a".repeat(16), fingerprint: "AAAA", ageMs: 1000, nonConforme: false, nick: "Talia", role: null, squad: 0, squadWanted: null,
		health: 4, locomotion: "on_foot", paused: false, overlayOk: true, medic: null, backup: null, ...p,
	};
}
function viewWith(o: { status?: EngineView["status"]; me?: Partial<MeView>; allies?: AllyView[] }): EngineView {
	const me: MeView = {
		id: null, fingerprint: null, nick: "Vortex", role: null, squad: 0, health: 5, locomotion: "seated", paused: false, overlayOk: false,
		medicReq: false, backupReq: false, answeringMedic: null, answeringBackup: null, medicResponders: [], backupResponders: [], medicAgeMs: null, backupAgeMs: null, closedBy: null, ...o.me,
	};
	return { status: o.status ?? "membre", me, allies: o.allies ?? [] } as unknown as EngineView;
}
const row = (r: Partial<OverlayRow>): OverlayRow => ({ nick: "Talia", me: false, health: 4, state: "alive", medic: false, ...r });

test("moi en premier, puis seulement les alliés qui ont accepté", () => {
	const rows = overlayRows(viewWith({ allies: [ally({ nick: "Talia" }), ally({ nick: "Jax", overlayOk: false })] }));
	assert.deepEqual(rows, [row({ nick: "Vortex", me: true, health: 5 }), row({ nick: "Talia" })]);
});

test("jamais d'allié sans données, en pause, trop vieux ou non conforme", () => {
	const rows = overlayRows(viewWith({
		allies: [
			ally({ nick: "A", health: null }),
			ally({ nick: "B", health: 3, paused: true }),
			ally({ nick: "C", ageMs: 30_000 }),
			ally({ nick: "D", nonConforme: true }),
			ally({ nick: "E", health: 0, paused: true }),
		],
	}));
	assert.deepEqual(rows.map((r) => r.nick), ["Vortex", "E"]);
	assert.equal(rows[1]!.state, "dead");
});

test("au sol, mort et vivant", () => {
	const rows = overlayRows(viewWith({
		allies: [ally({ nick: "A", health: 0, locomotion: "downed" }), ally({ nick: "B", health: 0, locomotion: "on_foot" }), ally({ nick: "C", health: 3 })],
	}));
	assert.deepEqual(rows.slice(1), [row({ nick: "A", health: null, state: "downed" }), row({ nick: "B", health: null, state: "dead" }), row({ nick: "C", health: 3 })]);
});

test("pas de demande de médecin affichée pour un mort", () => {
	const medic = { sinceMs: 1000, responders: [] };
	const rows = overlayRows(viewWith({ allies: [ally({ nick: "A", health: 0, locomotion: "on_foot", medic }), ally({ nick: "B", health: 2, medic })] }));
	assert.equal(rows[1]!.medic, false);
	assert.equal(rows[2]!.medic, true);
});

test("hors groupe : moi seul", () => {
	const rows = overlayRows(viewWith({ status: "hors_groupe", me: { medicReq: true }, allies: [ally({})] }));
	assert.deepEqual(rows, [row({ nick: "Vortex", me: true, health: 5, medic: true })]);
});

test("moi en pause n'apparais pas, sauf au sol", () => {
	assert.deepEqual(overlayRows(viewWith({ status: "hors_groupe", me: { paused: true } })), []);
	assert.deepEqual(overlayRows(viewWith({ status: "hors_groupe", me: { paused: true, health: 0, locomotion: "downed" } })), [row({ nick: "Vortex", me: true, health: null, state: "downed" })]);
	assert.deepEqual(overlayRows(viewWith({ status: "hors_groupe", me: { health: null } })), []);
});

test("l'historique rend l'état d'il y a N secondes, jamais plus récent", () => {
	const h = new OverlayHistory();
	h.push(0, [row({ health: 5 })]);
	h.push(10_000, [row({ health: 2 })]);
	assert.equal(h.at(12_000, 5)![0]!.health, 5);
	assert.equal(h.at(12_000, 1)![0]!.health, 2);
	assert.equal(h.at(5_000, 60), null);
});

test("l'historique oublie au-delà de maxAgeMs", () => {
	const h = new OverlayHistory(16_000);
	h.push(0, [row({ health: 1 })]);
	h.push(5_000, [row({ health: 2 })]);
	h.push(20_000, [row({ health: 3 })]);
	assert.equal(h.at(20_000, 18), null);
	assert.equal(h.at(20_000, 15)![0]!.health, 2);
});

test("cleanStream : défauts pour tout champ absent ou faux", () => {
	assert.deepEqual(cleanStream(null), STREAM_DEFAULTS);
	assert.deepEqual(STREAM_DEFAULTS, {
		on: false, port: 8790, delay: 60, style: "a", bg: true, scale: 100, used: false, game: false, gameCorner: "tl", gameX: null, gameY: null, inCapture: false,
	});
	assert.deepEqual(cleanStream({ corner: "tr", style: "c" }), { ...STREAM_DEFAULTS, style: "c" }, "ancien réglage du coin (memo.json) oublié");
	assert.deepEqual(cleanStream({ port: 80, delay: 901, style: "b", scale: 110, on: "oui", bg: 1 }), STREAM_DEFAULTS);
	assert.equal(cleanStream({ delay: 0 }).delay, 0);
	assert.equal(cleanStream({ delay: 1.5 }).delay, 60);
});

test("mergeStream : valeur fausse refusée, champs absents gardés", () => {
	for (const bad of [{ delay: -1 }, { delay: 1.5 }, { delay: 901 }, { port: 70000 }, { port: 1023 }, { on: "oui" }, { style: "b" }, { scale: 110 }, { bg: 1 }]) {
		assert.throws(() => mergeStream(STREAM_DEFAULTS, bad), /paramètre \w+ invalide/, JSON.stringify(bad));
	}
	assert.deepEqual(mergeStream(STREAM_DEFAULTS, { style: "c", bg: false }), { ...STREAM_DEFAULTS, style: "c", bg: false });
	assert.deepEqual(mergeStream(STREAM_DEFAULTS, { delay: 0, port: 9000 }), { ...STREAM_DEFAULTS, delay: 0, port: 9000 });
	assert.deepEqual(mergeStream(STREAM_DEFAULTS, { corner: "tr" }), STREAM_DEFAULTS, "le coin n'existe plus : ignoré");
	assert.deepEqual(mergeStream(STREAM_DEFAULTS, { used: true }), STREAM_DEFAULTS, "« déjà utilisé » ne se règle pas par commande");
	assert.equal(cleanStream({ used: true }).used, true, "gardé dans memo.json");
	assert.equal(cleanStream({ used: "oui" }).used, false);
});
