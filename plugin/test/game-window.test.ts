// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { GameWindow, gameWindowArgs, parsePosLine } from "../src/game-window.ts";
import { STREAM_DEFAULTS, cleanStream, mergeStream } from "../src/overlay.ts";

test("position libre : --x et --y seulement si les deux sont choisis", () => {
	assert.deepEqual(gameWindowArgs({ port: 8790, corner: "tl", x: 120, y: 340, inCapture: false }), [
		"--port", "8790", "--corner", "tl", "--x", "120", "--y", "340", "--stdin-watch",
	]);
	assert.deepEqual(gameWindowArgs({ port: 8790, corner: "tl", x: 120, y: null, inCapture: false }), ["--port", "8790", "--corner", "tl", "--stdin-watch"]);
});

test("ligne « pos X Y » du helper : lue, y compris négative (second écran)", () => {
	assert.deepEqual(parsePosLine("pos 120 340"), { x: 120, y: 340 });
	assert.deepEqual(parsePosLine("pos -1920 0\r"), { x: -1920, y: 0 });
	assert.equal(parsePosLine("bonjour"), null);
});

test("coins milieu : ml et mr acceptés, les autres inconnus refusés", () => {
	assert.equal(mergeStream(STREAM_DEFAULTS, { gameCorner: "ml" }).gameCorner, "ml");
	assert.equal(mergeStream(STREAM_DEFAULTS, { gameCorner: "mr" }).gameCorner, "mr");
	assert.throws(() => mergeStream(STREAM_DEFAULTS, { gameCorner: "mm" }));
});

test("position : nombre entier ou null ; autre valeur refusée", () => {
	assert.equal(mergeStream(STREAM_DEFAULTS, { gameX: 200, gameY: 80 }).gameX, 200);
	assert.equal(mergeStream({ ...STREAM_DEFAULTS, gameX: 200 }, { gameX: null }).gameX, null);
	assert.throws(() => mergeStream(STREAM_DEFAULTS, { gameX: "gauche" }));
	assert.throws(() => mergeStream(STREAM_DEFAULTS, { gameY: 1.5 }));
});

test("arguments du helper : caché à OBS par défaut, arrêt avec le plugin", () => {
	assert.deepEqual(gameWindowArgs({ port: 8790, corner: "br", inCapture: false }), ["--port", "8790", "--corner", "br", "--stdin-watch"]);
});

test("arguments du helper : visible dans OBS seulement si demandé", () => {
	assert.deepEqual(gameWindowArgs({ port: 9000, corner: "tl", inCapture: true }), [
		"--port",
		"9000",
		"--corner",
		"tl",
		"--stdin-watch",
		"--visible-in-capture",
	]);
});

test("sans helper installé : rien ne se lance, sans erreur", () => {
	const w = new GameWindow(null);
	assert.equal(w.available, false);
	assert.equal(w.start({ port: 8790, corner: "tl", inCapture: false }), false);
	assert.equal(w.running, false);
	w.stop();
});

test("helper introuvable sur le disque : indisponible", () => {
	const w = new GameWindow("Z:/inexistant/WingPulseOverlay.exe");
	assert.equal(w.available, false);
	assert.equal(w.start({ port: 8790, corner: "tl", inCapture: false }), false);
});

test("réglages par défaut : overlay par-dessus le jeu éteint, caché à OBS, coin haut-gauche", () => {
	assert.equal(STREAM_DEFAULTS.game, false);
	assert.equal(STREAM_DEFAULTS.inCapture, false);
	assert.equal(STREAM_DEFAULTS.gameCorner, "tl");
});

test("mémoire : un coin ou un booléen faux reprend la valeur par défaut", () => {
	const s = cleanStream({ game: "oui", gameCorner: "centre", inCapture: 1 });
	assert.equal(s.game, false);
	assert.equal(s.gameCorner, "tl");
	assert.equal(s.inCapture, false);
});

test("commande stream : coin inconnu refusé, réglage accepté", () => {
	assert.throws(() => mergeStream(STREAM_DEFAULTS, { gameCorner: "centre" }));
	assert.equal(mergeStream(STREAM_DEFAULTS, { game: true, gameCorner: "br" }).gameCorner, "br");
});
