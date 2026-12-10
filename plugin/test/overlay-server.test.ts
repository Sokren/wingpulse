// SPDX-License-Identifier: MPL-2.0
// Serveur de l'overlay : son propre port, lecture seule, aucun secret, Host strict, CSP sans cadre.
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { OverlayLook, OverlayRow } from "../src/overlay.ts";
import { OVERLAY_CSP, type OverlayServer, startOverlayServer } from "../src/overlay-server.ts";

const UI = fileURLToPath(new URL("../ui/", import.meta.url));
let rows: OverlayRow[] = [];
let look: OverlayLook = { style: "a", bg: true, scale: 100 };
let ov: OverlayServer;
before(async () => {
	ov = await startOverlayServer({ port: 0, uiDir: UI, rows: () => rows, look: () => look });
});
after(() => ov.close());

function call(port: number, method: string, path: string, host = `127.0.0.1:${port}`): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
	return new Promise((ok, ko) => {
		const req = request({ host: "127.0.0.1", port, method, path, headers: { host } }, (res) => {
			let b = "";
			res.on("data", (c) => (b += c));
			res.on("end", () => ok({ status: res.statusCode!, headers: res.headers, body: b }));
		});
		req.on("error", ko);
		req.end();
	});
}

test("sert la page avec la CSP de l'overlay, sans CORS", async () => {
	assert.match(OVERLAY_CSP, /frame-ancestors 'none'/);
	assert.match(OVERLAY_CSP, /default-src 'none'/);
	for (const p of ["/", "/?style=c&bg=0", "/overlay.js", "/overlay.css", "/api/overlay"]) {
		const r = await call(ov.port, "GET", p);
		assert.equal(r.status, 200, p);
		assert.equal(r.headers["content-security-policy"], OVERLAY_CSP, p);
		assert.equal(r.headers["access-control-allow-origin"], undefined, p);
		assert.equal(r.headers["x-content-type-options"], "nosniff", p);
	}
	assert.match((await call(ov.port, "GET", "/?style=a")).headers["content-type"] as string, /^text\/html/);
});

test("rend les lignes fournies", async () => {
	rows = [{ nick: "Talia", me: false, health: 3, state: "alive", medic: true }];
	const r = await call(ov.port, "GET", "/api/overlay");
	const body = JSON.parse(r.body);
	assert.deepEqual({ rows: body.rows, look: body.look }, { rows, look });
});

test("donne l'empreinte de la page OBS : OBS se recharge seul après une mise à jour de l'overlay", async () => {
	const v1 = JSON.parse((await call(ov.port, "GET", "/api/overlay")).body).v;
	assert.match(v1, /^[0-9a-f]{12}$/);
	assert.equal(JSON.parse((await call(ov.port, "GET", "/api/overlay")).body).v, v1, "stable tant que les fichiers ne changent pas");
});

test("rend l'apparence du moment : un changement se voit dans OBS sans toucher à l'adresse", async () => {
	look = { style: "c", bg: false, scale: 150 };
	assert.deepEqual(JSON.parse((await call(ov.port, "GET", "/api/overlay")).body).look, { style: "c", bg: false, scale: 150 });
});

test("refuse un Host étranger, toute écriture et tout autre chemin", async () => {
	assert.equal((await call(ov.port, "GET", "/", "evil.example:1234")).status, 403);
	assert.equal((await call(ov.port, "POST", "/api/overlay")).status, 405);
	assert.equal((await call(ov.port, "GET", "/_sct/cmd")).status, 404);
	assert.equal((await call(ov.port, "GET", "/api/view")).status, 404);
});

test("port pris : rejette avec EADDRINUSE", async () => {
	await assert.rejects(startOverlayServer({ port: ov.port, uiDir: UI, rows: () => [], look: () => look }), (e: NodeJS.ErrnoException) => e.code === "EADDRINUSE");
});

test("la page OBS n'utilise ni innerHTML ni animation", async () => {
	const { readFileSync } = await import("node:fs");
	const js = readFileSync(new URL("../ui/overlay/overlay.js", import.meta.url), "utf8");
	const css = readFileSync(new URL("../ui/overlay/overlay.css", import.meta.url), "utf8");
	assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
	assert.doesNotMatch(css, /@keyframes|animation|transition/);
	assert.match(js, /\/api\/overlay/);
});
