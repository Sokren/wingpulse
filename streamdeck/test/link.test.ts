// SPDX-License-Identifier: MPL-2.0
// Liaison de l'extension : jeton seulement vers l'appli locale, chaque refus → bon état, flux d'état lu.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Link, type LinkSettings, appBase, stateOf } from "../src/link.ts";
import type { LinkState, Received } from "../src/model.ts";

const KEY = "0123456789abcdef0123456789abcdef";
const STATUS = { v: 1, group: "membre", paused: false, my: { medic: null, backup: null, closed: null }, answering: { medic: null, backup: null }, reqs: [] };

type Seen = { url: string; init: RequestInit | undefined };
function fakeFetch(route: (url: string, init?: RequestInit) => Response | Promise<Response>) {
	const seen: Seen[] = [];
	const f = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		seen.push({ url, init });
		return route(url, init);
	}) as typeof fetch;
	return { f, seen };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sse = (...events: unknown[]) => new Response(events.map((e) => `event: status\ndata: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

function setup(settings: Partial<LinkSettings>, route: Parameters<typeof fakeFetch>[0]) {
	const states: LinkState[] = [];
	const statuses: Received[] = [];
	const { f, seen } = fakeFetch(route);
	const link = new Link({
		settings: () => ({ token: "tok", appUrl: "http://127.0.0.1:8743", pluginId: "WingPulse", ...settings }),
		onState: (s) => states.push(s),
		onStatus: (r) => statuses.push(r),
		fetch: f,
		now: () => 42,
		sleep: () => new Promise((ok) => setTimeout(ok, 1)),
	});
	return { link, states, statuses, seen };
}
const until = async (cond: () => boolean) => {
	for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
	assert.ok(cond());
};

test("adresse de l'appli : seulement cette machine, en http", () => {
	assert.equal(appBase("http://127.0.0.1:8743/x")?.href, "http://127.0.0.1:8743/");
	assert.ok(appBase("http://localhost:9000"));
	for (const u of ["https://127.0.0.1:8743", "http://192.168.1.2:8743", "http://evil.example:8743", "http://127.0.0.1", "pas une url"]) assert.equal(appBase(u), null, u);
});

test("codes de l'appli → état de la liaison", () => {
	assert.equal(stateOf(401), "badtoken");
	assert.equal(stateOf(403), "badtoken");
	assert.equal(stateOf(404), "plugin");
	assert.equal(stateOf(503), "plugin");
});

test("sans jeton : « Jeton ? », aucune requête", async () => {
	const { link, seen } = setup({ token: "" }, () => json(500, {}));
	assert.equal(link.state, "token");
	link.restart();
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(seen.length, 0);
	link.stop();
});

test("adresse étrangère : le jeton ne part pas", async () => {
	const { link, seen } = setup({ appUrl: "http://evil.example:8743" }, () => json(200, {}));
	link.restart();
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(seen.length, 0);
	link.stop();
});

test("jeton refusé : « Jeton refusé », on n'insiste pas", async () => {
	const { link, states, seen } = setup({}, () => json(401, { error: "unauthorized" }));
	link.restart();
	await until(() => states.includes("badtoken"));
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(seen.length, 1);
	link.stop();
});

test("plugin absent ou jeton non coché (404) : « WingPulse ? », nouvel essai", async () => {
	const { link, states, seen } = setup({}, () => json(404, { error: "unknown_command" }));
	link.restart();
	await until(() => seen.length >= 2);
	assert.deepEqual(states, ["plugin"]);
	link.stop();
});

test("appli injoignable : « Appli ? »", async () => {
	const { link, states } = setup({}, () => Promise.reject(new TypeError("fetch failed")));
	link.restart();
	await until(() => states.includes("app"));
	link.stop();
});

test("clé puis flux : états reçus, appel par l'appli avec le jeton, flux avec la clé seulement", async () => {
	const { link, states, statuses, seen } = setup({}, (url) => {
		if (url.endsWith("/call/stream_deck_link")) return json(200, { result: { port: 51234, key: KEY } });
		if (url === "http://127.0.0.1:51234/sd/events") return sse(STATUS, { ...STATUS, paused: true }, { nope: 1 });
		return json(404, {});
	});
	link.restart();
	await until(() => statuses.length >= 2);
	link.stop();
	assert.equal(states[0], "ok");
	assert.equal(statuses[1]!.status.paused, true);
	assert.equal(statuses[0]!.at, 42);
	const call = seen[0]!;
	assert.equal(call.url, "http://127.0.0.1:8743/api/v1/plugins/WingPulse/call/stream_deck_link");
	assert.equal((call.init?.headers as Record<string, string>).authorization, "Bearer tok");
	const stream = seen[1]!;
	assert.equal((stream.init?.headers as Record<string, string>).authorization, `Bearer ${KEY}`);
});

test("appui : commande et arguments envoyés ; refus de WingPulse (422) sans changer la liaison", async () => {
	const { link, seen, states } = setup({}, (url, init) => {
		if (url.endsWith("/call/answer")) return json(200, { result: null });
		if (url.endsWith("/call/request_medic")) return json(422, { error: "command_failed", reason: "hors groupe" });
		void init;
		return json(404, {});
	});
	assert.deepEqual(await link.call({ command: "answer", args: { kind: "medic", ally: "a".repeat(16) } }), { ok: true });
	assert.equal(seen[0]!.init?.body, JSON.stringify({ kind: "medic", ally: "a".repeat(16) }));
	assert.deepEqual(await link.call({ command: "request_medic" }), { ok: false, reason: "hors groupe" });
	assert.deepEqual(states, []);
	link.stop();
});
