// SPDX-License-Identifier: MPL-2.0
// Le déploiement du relais reprend tout seul l'annonce signée de docs/releases/latest.json : une installation ou une
// mise à jour ne l'efface plus. Aucun déploiement ici : seulement la lecture de l'annonce et le refus des options.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readAnnouncement } from "../lib/announcement.mjs";
import { toolLang } from "../lib/lang.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const A = { version: "0.2.1", sha256: "a".repeat(64), sig: "b".repeat(128) };

function tree(files: Record<string, unknown>): string {
	const dir = mkdtempSync(join(tmpdir(), "wp-annonce-"));
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), typeof body === "string" ? body : JSON.stringify(body));
	}
	return dir;
}

test("annonce : lue dans docs/releases/latest.json (celle des Releases)", () => {
	const dir = tree({ "docs/releases/latest.json": A, "plugin/plugin.json": { version: "0.2.1" } });
	try {
		assert.deepEqual(readAnnouncement(dir, {}), { ...A, from: "docs/releases/latest.json" });
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("annonce : les trois valeurs LATEST_* passent avant le fichier", () => {
	const dir = tree({ "docs/releases/latest.json": A });
	try {
		const env = { LATEST_VERSION: "0.3.0", LATEST_SHA256: "C".repeat(64), LATEST_SIG: "D".repeat(128) };
		assert.deepEqual(readAnnouncement(dir, env), { version: "0.3.0", sha256: "c".repeat(64), sig: "d".repeat(128), from: "LATEST_*" });
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("annonce : aucune → null ; mal formée → erreur, jamais un déploiement avec une annonce fausse", () => {
	const none = tree({ "plugin/plugin.json": { version: "0.2.1" } });
	const bad = tree({ "docs/releases/latest.json": { ...A, sig: "zz" } });
	try {
		assert.equal(readAnnouncement(none, {}), null);
		assert.throws(() => readAnnouncement(bad, {}), /mal formée|malformed/);
	} finally {
		rmSync(none, { recursive: true });
		rmSync(bad, { recursive: true });
	}
});

test("annonce : le dépôt contient celle de la dernière Release, signée pour la version du plugin", () => {
	const a = readAnnouncement(ROOT, {});
	const version = JSON.parse(readFileSync(join(ROOT, "plugin", "plugin.json"), "utf8")).version;
	assert.equal(a?.from, "docs/releases/latest.json");
	assert.equal(a?.version, version);
});

test("langue des outils : WINGPULSE_LANG d'abord, sinon celle du système", () => {
	assert.equal(toolLang({ WINGPULSE_LANG: "en" }, "fr-FR"), "en");
	assert.equal(toolLang({ WINGPULSE_LANG: "fr" }, "en-US"), "fr");
	assert.equal(toolLang({}, "fr-FR"), "fr");
	assert.equal(toolLang({}, "de-DE"), "en");
});

test("déploiement : un ancien nom d'option s'arrête avant tout, dans la langue choisie", () => {
	const r = spawnSync(process.execPath, [join(ROOT, "tools", "deployer-cloudflare.mjs"), "relay.example.com", "--essai"], {
		cwd: ROOT,
		encoding: "utf8",
		env: { ...process.env, WINGPULSE_LANG: "en" },
	});
	assert.equal(r.status, 2);
	assert.match(r.stderr, /Unknown option: --essai/);
});
