// SPDX-License-Identifier: MPL-2.0
// Page locale (architecture §7, test 3) : Host étranger refusé, aucun CORS, commande d'une autre origine refusée, CSP.
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { COMMAND_NAMES } from "../src/commands.ts";
import { LINK_COMMAND } from "../src/sd-link.ts";
import { GroupEngine } from "../src/engine.ts";
import { CSP, type UiServer, appOrigins, cspFor, startUiServer } from "../src/ui-server.ts";

let ui: UiServer;
let engine: GroupEngine;
before(async () => {
	engine = new GroupEngine();
	ui = await startUiServer(engine, { port: 0, uiDir: fileURLToPath(new URL("../ui/", import.meta.url)) });
});
after(() => ui.close());

function call(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
	return new Promise((ok, ko) => {
		const req = request({ host: "127.0.0.1", port: ui.port, method, path, headers: { host: `127.0.0.1:${ui.port}`, ...headers } }, (res) => {
			let b = "";
			res.on("data", (c) => (b += c));
			res.on("end", () => ok({ status: res.statusCode!, headers: res.headers, body: b }));
		});
		req.on("error", ko);
		if (body) req.write(body);
		req.end();
	});
}
const SELF = () => ({ "content-type": "application/json", origin: `http://127.0.0.1:${ui.port}` });
const cmd = (command: string, args?: unknown) => JSON.stringify({ command, args });

test("page servie avec CSP stricte, sans CORS", async () => {
	for (const p of ["/", "/i18n.js", "/app.js", "/style.css", "/logo.svg", "/favicon.svg", "/api/view"]) {
		const r = await call("GET", p);
		assert.equal(r.status, 200, p);
		assert.equal(r.headers["content-security-policy"], CSP);
		assert.equal(r.headers["x-content-type-options"], "nosniff");
		assert.equal(r.headers["access-control-allow-origin"], undefined);
		// L'appli vérifie la page par une connexion TCP, pas par le navigateur : same-origin partout.
		assert.equal(r.headers["cross-origin-resource-policy"], "same-origin", p);
	}
	assert.match(CSP, /script-src 'self'/);
	assert.match(CSP, /frame-ancestors 'none'/);
	assert.doesNotMatch(CSP, /unsafe/);
});

test("onglet de l'appli : seule l'appli de cette machine peut afficher la page dans un cadre", async () => {
	assert.deepEqual(appOrigins("http://127.0.0.1:8743"), ["http://127.0.0.1:8743", "http://localhost:8743"]);
	assert.deepEqual(appOrigins("http://localhost:8743/"), ["http://127.0.0.1:8743", "http://localhost:8743"]);
	// Adresse du réseau, https, sans port, illisible ou absente : aucun cadre.
	for (const u of ["http://192.168.0.10:8743", "https://127.0.0.1:8743", "http://127.0.0.1", "pas une url", undefined]) assert.deepEqual(appOrigins(u), [], String(u));
	assert.match(cspFor(appOrigins("http://127.0.0.1:8743")), /frame-ancestors http:\/\/127\.0\.0\.1:8743 http:\/\/localhost:8743(;|$)/);
	const framed = await startUiServer(new GroupEngine(), { port: 0, uiDir: fileURLToPath(new URL("../ui/", import.meta.url)), frameAncestors: appOrigins("http://127.0.0.1:8743") });
	try {
		const r = await new Promise<string>((ok, ko) =>
			request({ host: "127.0.0.1", port: framed.port, path: "/", headers: { host: `127.0.0.1:${framed.port}` } }, (res) => {
				res.resume();
				ok(String(res.headers["content-security-policy"]));
			}).on("error", ko).end(),
		);
		assert.match(r, /frame-ancestors http:\/\/127\.0\.0\.1:8743 /);
		assert.doesNotMatch(r, /frame-ancestors[^;]*(\*|'none'|192\.168)/);
	} finally {
		await framed.close();
	}
});

test("chemins relatifs seulement (page servie aussi sous /plugin-pages/<id>/<billet>/ par l'appli)", async () => {
	const html = (await call("GET", "/")).body;
	const js = (await call("GET", "/app.js")).body;
	assert.doesNotMatch(html, /(href|src)="\//);
	assert.doesNotMatch(js, /fetch\("\//);
	assert.match(js, /fetch\("_sct\/cmd"/);
	assert.doesNotMatch(js, /api\/view/, "le cadre isolé de l'appli ne peut lire aucun GET");
});

test("Host étranger refusé (DNS rebinding)", async () => {
	assert.equal((await call("GET", "/api/view", { host: "evil.example" })).status, 403);
	assert.equal((await call("GET", "/", { host: `127.0.0.1.evil.example:${ui.port}` })).status, 403);
});

test("commandes en accès direct : _sct/cmd, Origin de la page et JSON obligatoires", async () => {
	const body = cmd("profile", { nick: "Talia", role: 1 });
	assert.equal((await call("POST", "/_sct/cmd", { "content-type": "application/json" }, body)).status, 403, "sans Origin");
	assert.equal((await call("POST", "/_sct/cmd", { ...SELF(), origin: "https://evil.example" }, body)).status, 403, "Origin étrangère");
	assert.equal((await call("POST", "/_sct/cmd", { ...SELF(), origin: "null" }, body)).status, 403, "cadre opaque");
	assert.equal((await call("POST", "/_sct/cmd", { ...SELF(), "content-type": "text/plain" }, body)).status, 415, "pas du JSON");
	assert.equal((await call("POST", "/api/cmd/profile", SELF(), body)).status, 405, "ancien chemin");
	assert.equal((await call("OPTIONS", "/_sct/cmd", SELF())).status, 405, "aucun pré-vol");
	const ok = await call("POST", "/_sct/cmd", SELF(), body);
	assert.equal(ok.status, 200);
	assert.deepEqual(JSON.parse(ok.body), { result: null });
	assert.equal(engine.view().me.nick, "Talia");
	// L'état se lit par la même voie (le cadre isolé de l'appli ne peut lire que `_sct/cmd`).
	const v = await call("POST", "/_sct/cmd", SELF(), cmd("view"));
	assert.equal(v.status, 200);
	assert.deepEqual(JSON.parse(v.body).result, JSON.parse(JSON.stringify(engine.view())));
});

test("commandes inconnues et paramètres invalides refusés", async () => {
	for (const c of ["__proto__", "constructor", "toString", "inconnue", "requestMedic"]) {
		const r = await call("POST", "/_sct/cmd", SELF(), cmd(c, {}));
		assert.equal(r.status, 400, c);
		assert.equal(JSON.parse(r.body).error, "unknown_command");
	}
	const bad = await call("POST", "/_sct/cmd", SELF(), cmd("profile", { nick: "<img src=x>" }));
	assert.equal(bad.status, 422);
	assert.equal(JSON.parse(bad.body).error, "command_failed");
	assert.equal(engine.view().me.nick, "Talia", "pseudo inchangé");
	assert.equal((await call("POST", "/_sct/cmd", SELF(), cmd("exclude", { ally: "../../x" }))).status, 422);
	assert.equal((await call("POST", "/_sct/cmd", SELF(), cmd("answer", { kind: "autre", ally: "0123456789abcdef" }))).status, 422);
	assert.equal((await call("POST", "/_sct/cmd", SELF(), "x".repeat(5000))).status, 413);
	assert.equal((await call("POST", "/_sct/cmd", SELF(), "[]")).status, 400);
});

test("plugin.json déclare exactement les commandes du code, aux noms acceptés par l'appli", () => {
	const m = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8")) as { commands: Record<string, { args?: Record<string, string> }>; page?: unknown };
	assert.ok(m.page, "les commandes exigent une page");
	assert.deepEqual(Object.keys(m.commands).sort(), [...COMMAND_NAMES, LINK_COMMAND].sort());
	for (const [name, spec] of Object.entries(m.commands)) {
		assert.match(name, /^[a-z][a-z0-9_.-]{0,39}$/);
		for (const [a, t] of Object.entries(spec.args ?? {})) {
			assert.match(a, /^[A-Za-z][A-Za-z0-9_]{0,31}$/);
			assert.match(t, /^(string|number|integer|boolean)\??$/);
		}
	}
	// La page n'appelle que des commandes déclarées.
	const page = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
	for (const [, c] of page.matchAll(/cmd\("([^"]+)"/g)) assert.ok(Object.hasOwn(m.commands, c!), c);
	assert.doesNotMatch(page, /x-wingpulse|api\/cmd/);
});
