// SPDX-License-Identifier: MPL-2.0
// Manifeste de l'extension : mêmes actions que le code, versions concordantes, réglages sans bibliothèque distante.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const manifest = JSON.parse(read("../sdPlugin/manifest.json")) as {
	UUID: string; Version: string; CodePath: string; Nodejs: { Version: string }; Software: { MinimumVersion: string };
	Actions: { UUID: string; Controllers: string[]; Encoder?: { layout: string } }[];
};

test("actions du manifeste = actions du code", () => {
	const code = read("../src/plugin.ts");
	assert.equal(manifest.UUID, "com.wingpulse.streamdeck");
	assert.deepEqual(manifest.Actions.map((a) => a.UUID).sort(), ["backup", "medic", "presence", "requests"].map((x) => `${manifest.UUID}.${x}`));
	assert.match(code, /export const UUID = "com\.wingpulse\.streamdeck"/);
	for (const id of ["presence", "requests"]) assert.ok(code.includes(`\`\${UUID}.${id}\``), id);
	assert.match(code, /new RequestKey\("medic"\)/);
	assert.match(code, /new RequestKey\("backup"\)/);
	const dial = manifest.Actions.find((a) => a.UUID.endsWith(".requests"))!;
	assert.deepEqual(dial.Controllers, ["Encoder"]);
	assert.ok(existsSync(new URL(`../sdPlugin/${dial.Encoder!.layout}`, import.meta.url)));
	assert.match(code, /setFeedbackLayout\("layouts\/canvas\.json"\)/);
});

test("versions : manifeste = package.json ; Node 24, Stream Deck 7.1", () => {
	const pkg = JSON.parse(read("../package.json")) as { version: string };
	assert.equal(manifest.Version, `${pkg.version}.0`);
	assert.equal(manifest.Nodejs.Version, "24");
	assert.equal(manifest.Software.MinimumVersion, "7.1");
	assert.equal(manifest.CodePath, "bin/plugin.js");
});

test("réglages : aucun script distant, aucun innerHTML, texte seulement", () => {
	const html = read("../sdPlugin/ui/settings.html");
	const js = read("../sdPlugin/ui/settings.js");
	assert.doesNotMatch(html, /<script[^>]+src="https?:/);
	assert.match(html, /Content-Security-Policy/);
	assert.doesNotMatch(js, /innerHTML|eval\(|new Function/);
	assert.doesNotMatch(js, /fetch\(/, "les réglages ne parlent qu'à Stream Deck");
});
