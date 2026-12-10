// SPDX-License-Identifier: MPL-2.0
// L'installeur du relais demande la langue au début (anglais en premier), sauf si --fr ou --en est donné.
// Aucun réseau : l'entrée se ferme à la question du nom du relais, l'installeur s'arrête là.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const run = (input: string, ...args: string[]) =>
	spawnSync(process.execPath, [join(ROOT, "tools", "installer-relais.mjs"), ...args], { cwd: ROOT, input, encoding: "utf8" }).stdout;

test("installeur : la langue est demandée au début, anglais en premier (1 = anglais)", () => {
	const out = run("1\n");
	assert.match(out, /Language \/ Langue : \[1\] English {2}\[2\] Français/);
	assert.match(out, /Relay name/);
	assert.doesNotMatch(out, /Nom du relais/);
});

test("installeur : Entrée = anglais, quelle que soit la langue du système", () => {
	const out = run("\n");
	assert.match(out, /\[2\] Français {2}\(1\)/);
	assert.match(out, /Relay name/);
	assert.doesNotMatch(out, /Nom du relais/);
});

test("installeur : 2 = français", () => {
	const out = run("2\n");
	assert.match(out, /Nom du relais/);
	assert.doesNotMatch(out, /Relay name/);
});

test("installeur : réponse invalide → la question revient", () => {
	const out = run("x\nen\n");
	assert.equal(out.split("Language / Langue").length - 1, 2);
	assert.match(out, /Relay name/);
});

test("installeur : --fr / --en ne posent pas la question", () => {
	const fr = run("", "--fr");
	assert.doesNotMatch(fr, /Language \/ Langue/);
	assert.match(fr, /Nom du relais/);
	const en = run("", "--en");
	assert.doesNotMatch(en, /Language \/ Langue/);
	assert.match(en, /Relay name/);
});
