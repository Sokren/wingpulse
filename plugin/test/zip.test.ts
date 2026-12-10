// SPDX-License-Identifier: MPL-2.0
// Zip des testeurs : relu entrée par entrée, il contient le README et exactement le dossier du plugin, sans données
// ni rien de personnel, et deux fabrications donnent la même empreinte.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";

// Valeurs lues sur la machine qui lance le test : rien de personnel n'est écrit dans le dépôt.
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NAME_RE = new RegExp(`\\b${escapeRe(userInfo().username)}\\b`, "i");
const HOME = homedir();
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[a-z]{2,}/i;

function readZip(zip: Buffer): Map<string, Buffer> {
	const out = new Map<string, Buffer>();
	const end = zip.length - 22;
	assert.equal(zip.readUInt32LE(end), 0x06054b50);
	let p = zip.readUInt32LE(end + 16);
	for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
		assert.equal(zip.readUInt32LE(p), 0x02014b50);
		const n = zip.readUInt16LE(p + 28), at = zip.readUInt32LE(p + 42), size = zip.readUInt32LE(p + 20);
		const name = zip.subarray(p + 46, p + 46 + n).toString("utf8");
		const ln = zip.readUInt16LE(at + 26);
		const data = inflateRawSync(zip.subarray(at + 30 + ln, at + 30 + ln + size));
		assert.equal(crc32(data), zip.readUInt32LE(p + 16), name);
		out.set(name, data);
		p += 46 + n;
	}
	return out;
}

test("zip des testeurs : README + dossier WingPulse/, rien de personnel, empreinte stable", { timeout: 30_000 }, () => {
	const dir = mkdtempSync(join(tmpdir(), "wp-zip-"));
	try {
		const tool = fileURLToPath(new URL("../../tools/zip-plugin.mjs", import.meta.url));
		execFileSync(process.execPath, [tool, dir]);
		const version = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8")).version;
		const zip = readFileSync(join(dir, `WingPulse-${version}.zip`));
		const sha = readFileSync(join(dir, `WingPulse-${version}.zip.sha256.txt`), "utf8");
		const files = readZip(zip);
		const names = [...files.keys()];
		assert.equal(names[0], "README.txt");
		for (const n of names.slice(1)) assert.match(n, /^WingPulse\/(plugin\.json|package\.json|(src|core)\/[a-z-]+\.ts|ui\/(overlay\/)?[a-z0-9.-]+|overlay-window\/WingPulseOverlay\.exe)$/, n);
		for (const need of ["WingPulse/plugin.json", "WingPulse/src/main.ts", "WingPulse/core/index.ts", "WingPulse/ui/index.html", "WingPulse/ui/i18n.js"]) assert.ok(files.has(need), need);
		assert.deepEqual(files.get("WingPulse/ui/app.js"), readFileSync(new URL("../ui/app.js", import.meta.url)));
		for (const [n, data] of files) {
			const text = data.toString("utf8");
			assert.doesNotMatch(text, NAME_RE, n);
			assert.ok(!text.includes(HOME), n);
			// L'exécutable est binaire : l'adresse n'y est cherchée que dans les fichiers texte.
			if (!n.endsWith(".exe")) assert.doesNotMatch(text, EMAIL_RE, n);
		}
		execFileSync(process.execPath, [tool, dir]);
		assert.equal(readFileSync(join(dir, `WingPulse-${version}.zip.sha256.txt`), "utf8"), sha);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
