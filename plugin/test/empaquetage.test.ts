// SPDX-License-Identifier: MPL-2.0
// Le plugin empaqueté tourne comme l'appli le lance : `node --permission`, lecture limitée à son dossier, écriture
// à `data/`, avec une appli simulée (access/me + flux SSE). Et il refuse de tourner avec des droits en trop.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

async function fakeApp(can: Record<string, boolean>) {
	const announced: unknown[] = [];
	const replies: unknown[] = [];
	const streams: import("node:http").ServerResponse[] = [];
	const server = createServer((req, res) => {
		if (req.headers.authorization !== "Bearer jeton-de-test") return void res.writeHead(401).end();
		if (req.url === "/api/v1/access/me") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ kind: "plugin", level: "read", custom: true, can }));
		if ((req.url === "/api/v1/plugins/self/page" || req.url === "/api/v1/plugins/self/reply") && req.method === "POST") {
			let b = "";
			req.on("data", (c) => (b += c));
			req.on("end", () => {
				(req.url!.endsWith("/reply") ? replies : announced).push(JSON.parse(b));
				res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
			});
			return;
		}
		if (req.url === "/api/v1/events") {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(`event: state\ndata: ${JSON.stringify({ vitals: [{ id: "health", available: true, percent: 55 }], character: { locomotion: "seated", condition: "alive", location: "Lorville" } })}\n\n`);
			streams.push(res);
			return;
		}
		res.writeHead(404).end();
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	const a = server.address();
	/** Comme le hub de l'appli : commande de la page remise au plugin sur son flux. */
	const command = (msg: { id: string; command: string; args: unknown }) => {
		for (const r of streams) r.write(`event: page.command\ndata: ${JSON.stringify(msg)}\n\n`);
	};
	/** Comme la porte d'appel de l'appli : appel d'un autre outil (extension Stream Deck) remis au plugin. */
	const call = (msg: { id: string; command: string; args: unknown }) => {
		for (const r of streams) r.write(`event: plugin.call\ndata: ${JSON.stringify({ ...msg, from: { kind: "external", name: "Stream Deck" } })}\n\n`);
	};
	return { server, announced, replies, command, call, url: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}` };
}

function launch(dir: string, appUrl: string, port: number) {
	// Comme l'appli (src/web/plugins/node-args.ts) : dès Node 25, le modèle de permissions bloque aussi le réseau, et
	// l'appli ouvre `--allow-net` (fichiers toujours limités au dossier du plugin) ; Node 24 ne connaît pas ce drapeau.
	const net = Number(process.versions.node.split(".")[0]) >= 25 ? ["--allow-net"] : [];
	return spawn(process.execPath, ["--permission", `--allow-fs-read=${dir}`, `--allow-fs-write=${join(dir, "data")}`, ...net, join(dir, "src", "main.ts")], {
		cwd: dir,
		// Comme l'appli (contrat 1.16.0) : le port de la page arrive dans SC_TELEMETRY_PAGE_PORT.
		env: { SC_TELEMETRY_PAGE_PORT: String(port), SC_TELEMETRY_URL: appUrl, SC_TELEMETRY_TOKEN: "jeton-de-test", SC_TELEMETRY_PLUGIN_DIR: dir, SC_TELEMETRY_DATA_DIR: join(dir, "data"), SC_TELEMETRY_LANG: "fr" },
		stdio: ["ignore", "pipe", "pipe"],
	});
}

/** Arrête le plugin et attend sa fin (sous Windows, un dossier encore utilisé ne peut pas être effacé). */
async function stop(p: ReturnType<typeof launch> | null): Promise<void> {
	if (!p || p.exitCode !== null) return;
	const done = new Promise((ok) => p.on("exit", ok));
	p.kill();
	await done;
}

const getView = (port: number) =>
	new Promise<Record<string, unknown>>((ok, ko) => {
		request({ host: "127.0.0.1", port, path: "/api/view", headers: { host: `127.0.0.1:${port}` } }, (res) => {
			let b = "";
			res.on("data", (c) => (b += c));
			res.on("end", () => ok(JSON.parse(b)));
		}).on("error", ko).end();
	});

test("plugin empaqueté : tourne sous --permission avec une appli simulée", { timeout: 60_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "plugin-groupe-"));
	const app = await fakeApp({ "read.character": true, "read.events": true, "read.ship": false });
	let p: ReturnType<typeof launch> | null = null;
	try {
		execFileSync(process.execPath, [join(ROOT, "tools", "package-plugin.mjs"), dir]);
		// Port choisi par l'appli : `"page": {}`, aucun port fixe dans le manifeste ni dans les arguments.
		const manifest = JSON.parse(readFileSync(join(dir, "plugin.json"), "utf8")) as { page: unknown; contract: string; run: { args: string[] } };
		assert.deepEqual(manifest.page, {});
		assert.equal(manifest.contract, "1.16.0");
		assert.deepEqual(manifest.run.args, ["src/main.ts"]);
		const port = 20000 + Math.floor(Math.random() * 20000);
		p = launch(dir, app.url, port);
		let out = "";
		let err = "";
		p.stdout.on("data", (c) => (out += c));
		p.stderr.on("data", (c) => (err += c));
		const end = Date.now() + 15_000;
		while (!out.includes("Page du groupe") && Date.now() < end && p.exitCode === null) await new Promise((r) => setTimeout(r, 100));
		assert.match(out, new RegExp(`http://127\\.0\\.0\\.1:${port}`), err);
		// Le flux de l'appli est lu : santé 55 % → 3/5 dans la vue, et le lieu n'apparaît nulle part.
		let view: Record<string, unknown> = {};
		while (Date.now() < end) {
			view = await getView(port);
			if ((view.app as string) === "connecte") break;
			await new Promise((r) => setTimeout(r, 100));
		}
		assert.equal((view.me as { health: number }).health, 3);
		// La page est annoncée à l'appli avec son port, une fois liée.
		assert.deepEqual(app.announced, [{ port }]);
		assert.doesNotMatch(JSON.stringify(view), /Lorville/);
		// Commandes de la page par le hub (`page.command`) : exécutées, puis réponse par `self/reply`.
		const ok = "a".repeat(32);
		const ko = "b".repeat(32);
		app.command({ id: ok, command: "profile", args: { nick: "Talia", role: 2 } });
		app.command({ id: ko, command: "profile", args: { nick: "<img>" } });
		while (app.replies.length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
		const byId = new Map(app.replies.map((r) => [(r as { id: string }).id, r]));
		assert.deepEqual(byId.get(ok), { id: ok, result: null });
		assert.match(String((byId.get(ko) as { error?: string }).error), /pseudo/);
		assert.equal(((await getView(port)).me as { nick: string }).nick, "Talia");
		// Appels de l'extension Stream Deck (`plugin.call`) : la clé du flux, et rien d'autre que la liste.
		const lk = "c".repeat(32);
		const no = "d".repeat(32);
		app.call({ id: lk, command: "stream_deck_link", args: {} });
		app.call({ id: no, command: "profile", args: { nick: "Pirate", role: 1 } });
		while (app.replies.length < 4 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
		const calls = new Map(app.replies.map((r) => [(r as { id: string }).id, r as { result?: { port: number; key: string }; error?: string }]));
		assert.equal(calls.get(lk)?.result?.port, port);
		assert.match(String(calls.get(lk)?.result?.key), /^[0-9a-f]{32}$/);
		assert.match(String(calls.get(no)?.error), /non autorisée/);
		assert.equal(((await getView(port)).me as { nick: string }).nick, "Talia");
		const sd = await new Promise<{ status: number; body: string }>((ok, ko) => {
			const rq = request({ host: "127.0.0.1", port, path: "/sd/events", headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${calls.get(lk)!.result!.key}` } }, (res) => {
				res.once("data", (c: Buffer) => {
					ok({ status: res.statusCode!, body: c.toString() });
					res.destroy();
				});
			});
			rq.on("error", ko);
			rq.end();
		});
		assert.equal(sd.status, 200);
		assert.match(sd.body, /^event: status\ndata: \{"v":1,"group":"hors_groupe"/);
	} finally {
		await stop(p);
		app.server.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("plugin empaqueté : s'arrête tout seul avec des droits en trop", { timeout: 30_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "plugin-groupe-"));
	const app = await fakeApp({ "read.character": true, "read.events": true, "read.ship": true });
	try {
		execFileSync(process.execPath, [join(ROOT, "tools", "package-plugin.mjs"), dir]);
		// Port choisi par l'appli : `"page": {}`, aucun port fixe dans le manifeste ni dans les arguments.
		const manifest = JSON.parse(readFileSync(join(dir, "plugin.json"), "utf8")) as { page: unknown; contract: string; run: { args: string[] } };
		assert.deepEqual(manifest.page, {});
		assert.equal(manifest.contract, "1.16.0");
		assert.deepEqual(manifest.run.args, ["src/main.ts"]);
		const p = launch(dir, app.url, 20000 + Math.floor(Math.random() * 20000));
		let err = "";
		p.stderr.on("data", (c) => (err += c));
		const code = await new Promise<number | null>((ok) => p.on("exit", ok));
		assert.equal(code, 0, "arrêt voulu : l'appli ne le relance pas");
		assert.match(err, /droits en trop.*read\.ship/);
	} finally {
		app.server.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
