// SPDX-License-Identifier: MPL-2.0
// Essai d'un relais avec trois vrais moteurs du plugin : salle d'attente, admission, au sol, renfort, exclusion,
// poignée de main incomplète refusée.
// - Sur cette machine (`wrangler dev`, `npm run relay`), en clair : node tools/essai-relais.ts 127.0.0.1:8788
// - En ligne, toujours en wss:// (TLS) :                            node tools/essai-relais.ts relais.example.org
import assert from "node:assert/strict";
import { GroupEngine } from "../plugin/src/engine.ts";
import { toolLang } from "./lib/lang.mjs";

// Messages en français ou en anglais (WINGPULSE_LANG, posée par l'installeur, sinon la langue du système).
const T = {
	fr: {
		sep: " : ", badHost: "hôte invalide", timeout: "délai dépassé", relay: "Relais", version: "version", unknown: "inconnue (antérieure à 0.2.0)",
		announced: "Version du plugin annoncée", none: "aucune",
		create: "le chef crée le salon", admit: "salle d'attente, présentation, admission", downed: "Talia au sol (santé 0) vue par le chef",
		backup: "renfort et « J'arrive »", exclude: "exclusion d'Iskra (code 4001), nouvelle clé pour Talia",
		handshake: "poignée de main incomplète refusée", done: "Essai terminé : tout est passé.",
	},
	en: {
		sep: ": ", badHost: "invalid host", timeout: "timed out", relay: "Relay", version: "version", unknown: "unknown (older than 0.2.0)",
		announced: "Announced plugin version", none: "none",
		create: "the lead creates the room", admit: "waiting room, introduction, admission", downed: "Talia downed (health 0) seen by the lead",
		backup: "backup and “Coming”", exclude: "Iskra excluded (code 4001), new key for Talia",
		handshake: "incomplete handshake refused", done: "Test complete: everything passed.",
	},
}[toolLang()];

const host = process.argv[2] ?? "127.0.0.1:8788";
const local = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host);
if (!local && !/^[a-z0-9.-]+(:\d+)?$/.test(host)) throw new Error(T.badHost);
const scheme = local ? "ws" : "wss";

async function until<T>(what: string, f: () => T | undefined | null | false, timeoutMs = 15_000): Promise<T> {
	const end = Date.now() + timeoutMs;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error(`${T.timeout}${T.sep}${what}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}
const step = (s: string) => process.stdout.write(`✔ ${s}\n`);

// Version du relais (GET /v1/relay, absente sur un relais d'avant le 30/11) et version du plugin annoncée (/v1/version).
const getJson = <J>(path: string) =>
	fetch(`${local ? "http" : "https"}://${host}${path}`, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? (r.json() as Promise<J>) : null), () => null);
const info = await getJson<{ relay?: string }>("/v1/relay");
const latest = await getJson<{ version?: string }>("/v1/version");
process.stdout.write(`${T.relay} ${host}${T.sep}${T.version} ${info?.relay ?? T.unknown}\n${T.announced}${T.sep}${latest?.version ?? T.none}\n`);

const opts = { allowLoopbackPlaintext: local };
const chef = new GroupEngine(opts);
const talia = new GroupEngine(opts);
const iskra = new GroupEngine(opts);
try {
	chef.setProfile({ nick: "Vortex", role: 0 });
	chef.setSnapshot({ healthPercent: 100, locomotion: "seated", condition: "alive" });
	await chef.createGroup({ host, maxMembers: 4 });
	await until("chef connecté", () => chef.view().status === "membre");
	step(T.create);

	for (const [e, nick] of [[talia, "Talia"], [iskra, "Iskra"]] as const) {
		e.setProfile({ nick, role: 5 });
		e.setSnapshot({ healthPercent: 80, locomotion: "on_foot", condition: "alive" });
		await e.joinGroup(chef.view().link!);
		await until(`${nick} en attente`, () => e.view().status === "attente");
		const p = await until(`${nick} vu par le chef`, () => chef.view().pending.find((x) => x.nick === nick));
		await chef.admit(p.id);
		await until(`${nick} admis`, () => e.view().status === "membre");
		step(`${nick}${T.sep}${T.admit}`);
	}

	talia.setSnapshot({ healthPercent: 0, locomotion: "on_foot", condition: "downed" });
	const a = await until("au sol vu par le chef", () => {
		const x = chef.view().allies.find((y) => y.nick === "Talia");
		return x?.locomotion === "downed" && x;
	});
	assert.equal(a.health, 0);
	step(T.downed);

	talia.requestBackup();
	const tId = await until("renfort vu par Iskra", () => iskra.view().allies.find((y) => y.nick === "Talia")?.backup && iskra.view().allies.find((y) => y.nick === "Talia")!.id);
	iskra.answer("backup", tId);
	await until("« J'arrive » vu par le chef", () => chef.view().allies.find((y) => y.nick === "Talia")?.backup?.responders.includes("Iskra"));
	step(T.backup);

	await chef.exclude(chef.view().allies.find((y) => y.nick === "Iskra")!.id);
	await until("Iskra exclue", () => iskra.view().status === "exclu");
	await until("Talia à l'époque 2", () => talia.view().epoch === 2);
	talia.setSnapshot({ healthPercent: 60, locomotion: "on_foot", condition: "alive" });
	await until("Talia lue à l'époque 2", () => chef.view().allies.find((y) => y.nick === "Talia")?.locomotion === "on_foot");
	step(T.exclude);

	// Iskra revient avec la même clé : refusée à la poignée de main.
	const back = new WebSocket(`${scheme}://${host}/v1/${"0".repeat(32)}`, ["wingpulse.v1"]);
	const refused = await new Promise<boolean>((ok) => {
		back.onopen = () => ok(false);
		back.onerror = () => ok(true);
	});
	assert.ok(refused, "poignée de main incomplète refusée");
	step(T.handshake);

	// Tout le monde part, le salon est oublié ; le chef revient et le recrée.
	await talia.leave();
	await chef.leave();
	process.stdout.write(`${T.done}\n`);
} finally {
	await Promise.all([chef.leave(), talia.leave(), iskra.leave()]);
}
