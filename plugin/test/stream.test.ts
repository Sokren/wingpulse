// SPDX-License-Identifier: MPL-2.0
// Contrôleur de l'overlay : éteint par défaut, port fixe, port pris sans plantage, retard, réglages enregistrés.
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GroupEngine } from "../src/engine.ts";
import type { EngineView } from "../src/engine.ts";
import { STREAM_DEFAULTS, type StreamSettings } from "../src/overlay.ts";
import { StreamController } from "../src/stream.ts";

const UI = fileURLToPath(new URL("../ui/", import.meta.url));

async function freePort(): Promise<number> {
	const s = createServer();
	await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
	const p = (s.address() as { port: number }).port;
	await new Promise<void>((ok) => s.close(() => ok()));
	return p;
}
function get(port: number, path: string): Promise<{ status: number; body: string }> {
	return new Promise((ok, ko) => {
		const req = request({ host: "127.0.0.1", port, method: "GET", path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
			let b = "";
			res.on("data", (c) => (b += c));
			res.on("end", () => ok({ status: res.statusCode!, body: b }));
		});
		req.on("error", ko);
		req.end();
	});
}
const refused = (port: number) => get(port, "/").then(() => false, () => true);

function engineWithHealth(percent: number): GroupEngine {
	const e = new GroupEngine();
	e.setProfile({ nick: "Vortex", role: null });
	e.setSnapshot({ healthPercent: percent, locomotion: "seated", condition: "alive" });
	return e;
}
function controller(settings: Partial<StreamSettings>, view: () => EngineView, extra: { now?: () => number; onSave?: (s: StreamSettings) => void } = {}) {
	return new StreamController({ settings: { ...STREAM_DEFAULTS, ...settings }, uiDir: UI, view, ...extra });
}

test("éteint par défaut : aucun port ouvert", async () => {
	const port = await freePort();
	const c = controller({ port }, () => engineWithHealth(90).view());
	await c.start();
	try {
		assert.equal(c.state().listening, false);
		assert.equal(c.state().error, null);
		assert.equal(await refused(port), true);
	} finally {
		await c.stop();
	}
});

test("allumé : sert les lignes avec le retard", async () => {
	const port = await freePort();
	let now = 0;
	let e = engineWithHealth(95); // 5/5
	const c = controller({ port, on: true, delay: 60 }, () => e.view(), { now: () => now });
	await c.start();
	try {
		c.sample();
		now = 30_000;
		e = engineWithHealth(30); // 2/5
		c.sample();
		now = 70_000;
		assert.equal(c.state().listening, true);
		const rows = JSON.parse((await get(port, "/api/overlay")).body).rows;
		assert.equal(rows[0].health, 5);
		await c.set({ delay: 0 });
		assert.equal(JSON.parse((await get(port, "/api/overlay")).body).rows[0].health, 2);
		await c.set({ delay: 900 });
		assert.deepEqual(JSON.parse((await get(port, "/api/overlay")).body).rows, [], "rien d'aussi vieux : vide, jamais le direct");
	} finally {
		await c.stop();
	}
	assert.equal(await refused(port), true, "arrêté : port libéré");
});

test("port pris : l'erreur est dite, rien ne plante", async () => {
	const busy = createServer();
	await new Promise<void>((ok) => busy.listen(0, "127.0.0.1", ok));
	const port = (busy.address() as { port: number }).port;
	const c = controller({}, () => engineWithHealth(90).view());
	await c.start();
	try {
		await c.set({ on: true, port });
		assert.deepEqual({ listening: c.state().listening, error: c.state().error, on: c.state().on }, { listening: false, error: "port_busy", on: true });
		busy.close();
		const p2 = await freePort();
		await c.set({ port: p2 });
		assert.deepEqual({ listening: c.state().listening, error: c.state().error }, { listening: true, error: null });
	} finally {
		busy.close();
		await c.stop();
	}
});

test("changement de port : l'ancien est libéré", async () => {
	const p1 = await freePort();
	const c = controller({ port: p1, on: true }, () => engineWithHealth(90).view());
	await c.start();
	try {
		assert.equal((await get(p1, "/")).status, 200);
		const p2 = await freePort();
		await c.set({ port: p2 });
		assert.equal((await get(p2, "/")).status, 200);
		assert.equal(await refused(p1), true);
		await c.set({ on: false });
		assert.equal(await refused(p2), true);
	} finally {
		await c.stop();
	}
});

test("réglage invalide refusé, rien d'enregistré ; chaque changement est enregistré", async () => {
	const saved: StreamSettings[] = [];
	const c = controller({}, () => engineWithHealth(90).view(), { onSave: (s) => saved.push(s) });
	await c.start();
	try {
		await assert.rejects(c.set({ delay: 1000 }), /paramètre delay invalide/);
		assert.equal(saved.length, 0);
		await c.set({ style: "c" });
		assert.equal(saved.at(-1)!.style, "c");
		assert.deepEqual(c.look(), { style: "c", bg: true, scale: 100 }, "apparence servie à OBS");
		assert.equal(c.state().style, "c");
	} finally {
		await c.stop();
	}
});

test("le moteur expose l'état de l'overlay ; commande stream", async () => {
	const { runCommand } = await import("../src/commands.ts");
	const e = engineWithHealth(90);
	assert.equal(e.view().stream, null);
	const c = controller({}, () => e.view());
	e.setStream(c);
	await c.start();
	try {
		assert.deepEqual(e.view().stream, {
			...STREAM_DEFAULTS,
			listening: false,
			error: null,
			gameRunning: false,
			gamePlacing: false,
			gameAvailable: false,
			rows: [],
			visible: 0,
		});
		await runCommand(e, "stream", { delay: 30, style: "c" });
		assert.equal(e.view().stream!.delay, 30);
		assert.equal(e.view().stream!.style, "c");
		await assert.rejects(runCommand(e, "stream", { scale: 110 }), /paramètre scale invalide/);
	} finally {
		await c.stop();
	}
});

test("port libéré puis « Appliquer » sur le même port : l'overlay repart", async () => {
	const busy = createServer();
	await new Promise<void>((ok) => busy.listen(0, "127.0.0.1", ok));
	const port = (busy.address() as { port: number }).port;
	const c = controller({ port, on: true }, () => engineWithHealth(90).view());
	await c.start();
	try {
		assert.equal(c.state().error, "port_busy");
		await new Promise<void>((ok) => busy.close(() => ok()));
		await c.set({ port });
		assert.deepEqual({ listening: c.state().listening, error: c.state().error }, { listening: true, error: null });
	} finally {
		await c.stop();
	}
});

test("pastille : « déjà utilisé » dès le premier allumage, enregistré ; lignes servies et leur nombre pour l'aperçu", async () => {
	const saved: StreamSettings[] = [];
	const port = await freePort();
	const e = engineWithHealth(90);
	const c = controller({ port, delay: 0 }, () => e.view(), { onSave: (s) => saved.push(s) });
	await c.start();
	try {
		assert.equal(c.state().used, false);
		await c.set({ on: true });
		assert.equal(c.state().used, true);
		assert.equal(saved.at(-1)!.used, true);
		c.sample();
		assert.deepEqual(c.state().rows.map((r) => r.nick), ["Vortex"]);
		assert.equal(c.state().visible, 1);
		await c.set({ on: false });
		assert.equal(c.state().used, true, "reste vrai une fois éteint : la pastille grise reste");
		assert.equal(c.state().visible, 0, "éteint : rien à l'antenne");
	} finally {
		await c.stop();
	}
});

test("ancien memo.json allumé : « déjà utilisé » au démarrage", async () => {
	const c = controller({ port: await freePort(), on: true }, () => engineWithHealth(90).view());
	await c.start();
	try {
		assert.equal(c.state().used, true);
	} finally {
		await c.stop();
	}
});

test("vue du moteur avec l'overlay allumé sans retard : pas de boucle sans fin, l'aperçu suit le dernier échantillon", async () => {
	const e = engineWithHealth(90);
	const c = controller({ port: await freePort(), on: true, delay: 0 }, () => e.view());
	e.setStream(c);
	await c.start();
	try {
		c.sample();
		const v = e.view();
		assert.equal(v.stream!.visible, 1);
		assert.deepEqual(v.stream!.rows.map((r) => r.nick), ["Vortex"]);
	} finally {
		await c.stop();
	}
});
