// SPDX-License-Identifier: MPL-2.0
// Extension Stream Deck : appels externes limités, clé du flux, flux en lecture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { COMMAND_NAMES } from "../src/commands.ts";
import { GroupEngine } from "../src/engine.ts";
import { EXTERNAL_COMMANDS, LINK_COMMAND, SdLink, runCall } from "../src/sd-link.ts";
import { sdStatus } from "../src/sd-status.ts";
import { type UiServer, startUiServer } from "../src/ui-server.ts";

let ui: UiServer;
let engine: GroupEngine;
let link: SdLink;
before(async () => {
	engine = new GroupEngine();
	link = new SdLink({ status: () => sdStatus(engine.view()), tickMs: 20, heartbeatMs: 200 });
	ui = await startUiServer(engine, { port: 0, uiDir: fileURLToPath(new URL("../ui/", import.meta.url)), sdLink: link });
	link.setPort(ui.port);
});
after(async () => {
	link.closeAll();
	await ui.close();
});

/** Ouvre le flux et rend la réponse (les événements arrivent au fil de l'eau sur `res`). */
function open(key: string | null, host = `127.0.0.1:${ui.port}`): Promise<IncomingMessage> {
	return new Promise((ok, ko) => {
		const headers: Record<string, string> = { host };
		if (key !== null) headers.authorization = `Bearer ${key}`;
		const req = request({ host: "127.0.0.1", port: ui.port, path: "/sd/events", headers }, ok);
		req.on("error", ko);
		req.end();
	});
}
/** Lit les événements `status` jusqu'à `n`. */
function events(res: IncomingMessage, n: number): Promise<unknown[]> {
	return new Promise((ok) => {
		const out: unknown[] = [];
		let buf = "";
		res.on("data", (c: Buffer) => {
			buf += c.toString();
			let i: number;
			while ((i = buf.indexOf("\n\n")) >= 0) {
				const block = buf.slice(0, i);
				buf = buf.slice(i + 2);
				const data = block.split("\n").find((l) => l.startsWith("data:"));
				if (block.includes("event: status") && data) out.push(JSON.parse(data.slice(5)));
				if (out.length === n) {
					res.destroy();
					ok(out);
				}
			}
		});
	});
}
const ended = (res: IncomingMessage) => new Promise<void>((ok) => (res.on("end", ok), res.on("close", ok), res.resume()));

test("stream_deck_link : clé de 128 bits et port de la page", async () => {
	const r = (await runCall(engine, link, LINK_COMMAND, {})) as { port: number; key: string };
	assert.equal(r.port, ui.port);
	assert.match(r.key, /^[0-9a-f]{32}$/);
	const r2 = (await runCall(engine, link, LINK_COMMAND, {})) as { key: string };
	assert.notEqual(r2.key, r.key);
});

test("flux : sans clé, clé fausse ou Host étranger → refusé, sans CORS", async () => {
	await runCall(engine, link, LINK_COMMAND, {});
	const none = await open(null);
	assert.equal(none.statusCode, 401);
	none.resume();
	const bad = await open("0".repeat(32));
	assert.equal(bad.statusCode, 401);
	assert.equal(bad.headers["access-control-allow-origin"], undefined);
	bad.resume();
	const { key } = (await runCall(engine, link, LINK_COMMAND, {})) as { key: string };
	const host = await open(key, "evil.example:80");
	assert.equal(host.statusCode, 403);
	host.resume();
});

test("flux : ouvert sur la page, état tout de suite", async () => {
	const { key } = (await runCall(engine, link, LINK_COMMAND, {})) as { key: string };
	const res = await open(key);
	assert.equal(res.statusCode, 200);
	assert.match(String(res.headers["content-type"]), /^text\/event-stream/);
	const [first] = (await events(res, 1)) as [{ v: number; group: string }];
	assert.equal(first.v, 1);
	assert.equal(first.group, "hors_groupe");
});

test("flux : poussé quand l'état change, pas quand seul l'âge change ; battement sinon", async () => {
	let st = { v: 1, group: "membre", reqs: [{ id: "a", ageMs: 1 }] } as unknown as ReturnType<typeof sdStatus>;
	let t = 0;
	const l = new SdLink({ status: () => st, now: () => t, tickMs: 1_000_000, heartbeatMs: 15_000 });
	l.setPort(1);
	const { key } = l.issue();
	assert.ok(l.authorized(`Bearer ${key}`));
	const sent: string[] = [];
	const sink = { writeHead: () => sink, write: (x: string) => (sent.push(x), true), end: () => undefined, on: () => sink };
	l.attach(sink);
	assert.equal(sent.filter((x) => x.startsWith("event: status")).length, 1);
	st = { ...st, reqs: [{ id: "a", ageMs: 999 }] } as typeof st;
	t = 1000;
	l.tick();
	assert.equal(sent.filter((x) => x.startsWith("event: status")).length, 1, "âge seul : rien");
	st = { ...st, reqs: [] } as typeof st;
	l.tick();
	assert.equal(sent.filter((x) => x.startsWith("event: status")).length, 2, "demande partie : poussé");
	t = 20_000;
	l.tick();
	assert.equal(sent.filter((x) => x.startsWith("event: status")).length, 3, "battement");
	l.closeAll();
});

test("nouvelle clé : l'ancienne ne marche plus et son flux est coupé", async () => {
	const { key } = (await runCall(engine, link, LINK_COMMAND, {})) as { key: string };
	const res = await open(key);
	assert.equal(res.statusCode, 200);
	const done = ended(res);
	await runCall(engine, link, LINK_COMMAND, {});
	await done;
	const again = await open(key);
	assert.equal(again.statusCode, 401);
	again.resume();
});

test("appels externes : seulement la liste ; une commande de page est refusée", async () => {
	await runCall(engine, link, "resume", {});
	for (const c of ["create", "exclude", "join", "view", "leave", "stream", "admit", "nope"]) {
		await assert.rejects(runCall(engine, link, c, {}), /commande non autorisée/, c);
	}
	assert.equal(EXTERNAL_COMMANDS.has("view"), false);
	for (const c of EXTERNAL_COMMANDS) assert.ok(COMMAND_NAMES.includes(c), c);
});

test("plugin.json : commandes externes exactement celles de la liste, plus stream_deck_link", () => {
	const m = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8")) as { commands: Record<string, { external?: boolean; description?: string }> };
	const ext = Object.entries(m.commands).filter(([, c]) => c.external === true).map(([n]) => n).sort();
	assert.deepEqual(ext, [...EXTERNAL_COMMANDS, LINK_COMMAND].sort());
	for (const n of ext) assert.ok((m.commands[n]!.description ?? "").length <= 120, n);
});
