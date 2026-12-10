// SPDX-License-Identifier: MPL-2.0
// Test bout en bout : le contrôleur de stream lance le vrai helper (WingPulseOverlay.exe, npm run overlay:build),
// le helper tient tant que le plugin garde son entrée, puis se ferme à l'arrêt. Ignoré hors Windows ou sans le .exe.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { EngineView } from "../src/engine.ts";
import { GameWindow } from "../src/game-window.ts";
import { STREAM_DEFAULTS } from "../src/overlay.ts";
import { StreamController } from "../src/stream.ts";

const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, "..");
const exe = join(pluginDir, "overlay-window", "WingPulseOverlay.exe");
const skip = process.platform !== "win32" || !existsSync(exe) ? "helper absent ou hors Windows (npm run overlay:build)" : false;

const freePort = () =>
	new Promise<number>((ok, ko) => {
		const s = createServer();
		s.once("error", ko);
		s.listen(0, "127.0.0.1", () => {
			const port = (s.address() as { port: number }).port;
			s.close(() => ok(port));
		});
	});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("overlay par-dessus le jeu : le helper se lance, sert la donnée, puis se ferme avec le plugin", { skip, timeout: 30_000 }, async () => {
	const view = {
		status: "membre",
		me: {
			id: null, fingerprint: null, nick: "Vortex", role: null, squad: 0, health: 5, locomotion: "seated", paused: false,
			overlayOk: false, medicReq: false, backupReq: false, answeringMedic: null, answeringBackup: null, medicResponders: [],
			backupResponders: [], medicAgeMs: null, backupAgeMs: null, closedBy: null,
		},
		allies: [],
	} as unknown as EngineView;
	const game = new GameWindow(exe);
	assert.equal(game.available, true);
	const port = await freePort();
	const c = new StreamController({
		settings: { ...STREAM_DEFAULTS, on: true, port, game: true, gameCorner: "br", inCapture: false },
		uiDir: join(pluginDir, "ui"),
		view: () => view,
		game,
	});
	await c.start();
	try {
		await sleep(2500);
		assert.equal(c.state().listening, true);
		assert.equal(c.state().gameRunning, true, "le helper est lancé");
		const api = (await fetch(`http://127.0.0.1:${port}/api/overlay`).then((r) => r.json())) as { look: unknown };
		assert.deepEqual(api.look, { style: "a", bg: true, scale: 100 });
		await sleep(1500);
		assert.equal(game.running, true, "le helper reste vivant tant que le plugin tient son entrée");
		// Placement à la souris : « start » attrape la souris, « end » renvoie la position (aucun déplacement ici).
		await c.set({ place: "start" });
		assert.equal(c.state().gamePlacing, true);
		await c.set({ place: "end" });
		await sleep(1000);
		assert.equal(c.state().gamePlacing, false);
		assert.equal(typeof c.state().gameX, "number", "position renvoyée par le helper et enregistrée");
		assert.equal(typeof c.state().gameY, "number");
	} finally {
		await c.stop();
	}
	await sleep(1500);
	assert.equal(game.running, false, "arrêt : le helper est fermé");
});
