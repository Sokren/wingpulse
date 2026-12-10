// SPDX-License-Identifier: MPL-2.0
// core/ doit tourner tel quel dans Node, les Workers et le navigateur : aucune API propre à une plateforme.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const FORBIDDEN: [RegExp, string][] = [
	[/from\s+["']node:/, "import node:*"],
	[/\bBuffer\b/, "Buffer"],
	[/\bprocess\./, "process"],
	[/\brequire\(/, "require"],
	[/\bfetch\(/, "réseau (fetch)"],
	[/\bWebSocket\b/, "réseau (WebSocket)"],
	[/\bconsole\./, "journalisation"],
	[/\bDate\.now\(|new Date\(/, "horloge implicite"],
	[/\bMath\.random\(/, "hasard non cryptographique"],
];

test("core/src : aucune API de plateforme, ni réseau, ni horloge implicite", () => {
	const dir = new URL("../src/", import.meta.url);
	for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
		const src = readFileSync(new URL(f, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
		for (const [re, what] of FORBIDDEN) assert.ok(!re.test(src), `${f} : ${what}`);
	}
});
