// SPDX-License-Identifier: MPL-2.0
// L'extension compilée (bin/plugin.js) lancée comme Stream Deck la lance, face à un faux Stream Deck (WebSocket),
// une fausse appli (porte d'appel) et un faux WingPulse (flux d'état) : touches, molette, appels.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { WebSocketServer, type WebSocket } from "ws";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const KEY = "0123456789abcdef0123456789abcdef";
const A = "aaaaaaaaaaaaaaaa";
const STATUS = {
	v: 1, group: "membre", paused: false, my: { medic: null, backup: null, closed: null }, answering: { medic: null, backup: null },
	reqs: [{ id: A, kind: "medic", nick: "Lyra", squad: "Alpha", ageMs: 5000, responders: 0 }],
};

const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as { port: number }).port)));
const svgOf = (url: string) => Buffer.from(url.split(",")[1]!, "base64").toString("utf8");

test("extension compilée : réglages, touche médecin, molette, appels par l'appli", { timeout: 60_000 }, async () => {
	const out = mkdtempSync(join(tmpdir(), "wp-sd-"));
	execFileSync(process.execPath, [join(ROOT, "tools", "package-streamdeck.mjs"), out]);
	const dir = join(out, "com.wingpulse.streamdeck.sdPlugin");

	// Logo WingPulse : icône de l'extension (aile dorée sur cadre sombre), catégorie blanche transparente, réglages.
	const pixel = (file: string, x: number, y: number) => {
		const png = readFileSync(join(dir, "imgs", file));
		const w = png.readUInt32BE(16);
		const raw = inflateSync(png.subarray(png.indexOf("IDAT") + 4, png.indexOf("IEND") - 8));
		const o = y * (w * 4 + 1) + 1 + x * 4;
		return [...raw.subarray(o, o + 4)];
	};
	assert.deepEqual(pixel("plugin.png", 128, 85), [226, 184, 74, 255], "aile dorée");
	assert.deepEqual(pixel("plugin.png", 20, 128), [12, 17, 24, 255], "cadre sombre");
	assert.deepEqual(pixel("plugin@2x.png", 256, 170), [226, 184, 74, 255]);
	assert.equal(pixel("plugin.png", 0, 0)[3], 0, "coins arrondis transparents");
	assert.deepEqual(pixel("category@2x.png", 28, 19), [255, 255, 255, 255], "catégorie : aile blanche");
	assert.equal(pixel("category@2x.png", 2, 28)[3], 0, "catégorie : fond transparent");
	assert.ok(existsSync(join(dir, "ui", "logo.svg")));
	assert.ok(!existsSync(join(dir, "imgs", "category.svg")));

	// Faux WingPulse : flux d'état ouvert par la clé.
	const wp = createServer((req, res) => {
		if (req.url !== "/sd/events" || req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401).end();
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.write(`event: status\ndata: ${JSON.stringify(STATUS)}\n\n`);
	});
	const wpPort = await listen(wp);
	// Fausse appli : porte d'appel, jeton « tok » seulement.
	const calls: { command: string; body: unknown }[] = [];
	const app = createServer((req, res) => {
		const m = /^\/api\/v1\/plugins\/WingPulse\/call\/([a-z_]+)$/.exec(req.url ?? "");
		if (req.method !== "POST" || !m || req.headers.authorization !== "Bearer tok") return void res.writeHead(404).end("{}");
		let b = "";
		req.on("data", (c) => (b += c));
		req.on("end", () => {
			calls.push({ command: m[1]!, body: JSON.parse(b || "{}") });
			const result = m[1] === "stream_deck_link" ? { port: wpPort, key: KEY } : null;
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result }));
		});
	});
	const appPort = await listen(app);

	// Faux Stream Deck.
	const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
	await new Promise((ok) => wss.on("listening", ok));
	const sdPort = (wss.address() as { port: number }).port;
	const sent: Record<string, unknown>[] = [];
	let sock: WebSocket | null = null;
	wss.on("connection", (ws) => {
		sock = ws;
		ws.on("message", (raw) => {
			const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
			sent.push(msg);
			if (msg.event === "getGlobalSettings") {
				ws.send(JSON.stringify({ event: "didReceiveGlobalSettings", id: msg.id, payload: { settings: { token: "tok", appUrl: `http://127.0.0.1:${appPort}` } } }));
			}
		});
	});
	const info = {
		application: { font: "Segoe UI", language: "fr", platform: "windows", platformVersion: "10.0", version: "7.1.0.0" },
		plugin: { uuid: "com.wingpulse.streamdeck", version: "0.1.0.0" },
		devicePixelRatio: 2,
		colors: {},
		devices: [{ id: "dev1", name: "Stream Deck +", size: { columns: 4, rows: 2 }, type: 7 }],
	};
	const p = spawn(process.execPath, [join(dir, "bin", "plugin.js"), "-port", String(sdPort), "-pluginUUID", "com.wingpulse.streamdeck", "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
	let err = "";
	p.stderr.on("data", (c) => (err += c));
	const until = async (what: string, cond: () => boolean) => {
		const end = Date.now() + 15_000;
		while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 30));
		assert.ok(cond(), `${what} ; stderr : ${err}`);
	};
	const send = (o: Record<string, unknown>) => sock!.send(JSON.stringify(o));
	const lastImage = (ctx: string, event: string) => {
		const m = sent.filter((x) => x.event === event && x.context === ctx).at(-1) as { payload: { image?: string; canvas?: string } } | undefined;
		const u = m?.payload.image ?? m?.payload.canvas;
		return u ? svgOf(u) : "";
	};

	try {
		await until("enregistrement", () => sent.some((m) => m.event === "registerPlugin"));
		await until("lien demandé à l'appli", () => calls.some((c) => c.command === "stream_deck_link"));
		const where = (column: number, row: number, controller: string) => ({ controller, coordinates: { column, row }, isInMultiAction: false, settings: {}, state: 0 });
		send({ event: "willAppear", action: "com.wingpulse.streamdeck.medic", context: "k1", device: "dev1", payload: where(0, 0, "Keypad") });
		send({ event: "willAppear", action: "com.wingpulse.streamdeck.requests", context: "d1", device: "dev1", payload: where(0, 0, "Encoder") });
		await until("touche médecin dessinée", () => lastImage("k1", "setImage").includes("Médecin"));
		await until("disposition de la molette", () => sent.some((m) => m.event === "setFeedbackLayout" && m.context === "d1"));
		await until("molette : 1 demande de médecin", () => /fill="#b3261e"/.test(lastImage("d1", "setFeedback")));

		// Touche : appui court → demande de médecin par l'appli.
		send({ event: "keyDown", action: "com.wingpulse.streamdeck.medic", context: "k1", device: "dev1", payload: where(0, 0, "Keypad") });
		send({ event: "keyUp", action: "com.wingpulse.streamdeck.medic", context: "k1", device: "dev1", payload: where(0, 0, "Keypad") });
		await until("request_medic", () => calls.some((c) => c.command === "request_medic"));

		// Molette : tourner → Lyra ; appuyer → « J'y vais ».
		send({ event: "dialRotate", action: "com.wingpulse.streamdeck.requests", context: "d1", device: "dev1", payload: { ...where(0, 0, "Encoder"), ticks: 1, pressed: false } });
		await until("Lyra affichée", () => lastImage("d1", "setFeedback").includes("Lyra"));
		send({ event: "dialDown", action: "com.wingpulse.streamdeck.requests", context: "d1", device: "dev1", payload: where(0, 0, "Encoder") });
		send({ event: "dialUp", action: "com.wingpulse.streamdeck.requests", context: "d1", device: "dev1", payload: where(0, 0, "Encoder") });
		await until("answer", () => calls.some((c) => c.command === "answer"));
		assert.deepEqual(calls.find((c) => c.command === "answer")!.body, { kind: "medic", ally: A });
		// Le jeton n'apparaît dans aucun message envoyé à Stream Deck.
		assert.doesNotMatch(JSON.stringify(sent), /"tok"/);
	} finally {
		p.kill();
		await new Promise((r) => p.once("exit", r));
		wss.close();
		app.close();
		wp.closeAllConnections();
		wp.close();
		rmSync(out, { recursive: true, force: true });
	}
});
