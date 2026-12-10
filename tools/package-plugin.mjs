#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Empaquette le plugin dans dist/plugin/WingPulse/ : un dossier autonome, sans node_modules, que l'on copie dans le
// dossier `plugins` de l'appli. core/ est copié dedans (le bac à sable --permission interdit de lire hors du dossier).
// Usage : node tools/package-plugin.mjs [dossier de sortie]
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(process.argv[2] ?? join(ROOT, "dist", "plugin", "WingPulse"));
if (!OUT.startsWith(join(ROOT, "dist")) && !process.argv[2]) throw new Error("sortie hors de dist/");

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "src"), { recursive: true });
mkdirSync(join(OUT, "core"), { recursive: true });
mkdirSync(join(OUT, "data"), { recursive: true });

for (const f of readdirSync(join(ROOT, "core", "src")).filter((x) => x.endsWith(".ts")))
	cpSync(join(ROOT, "core", "src", f), join(OUT, "core", f));

for (const f of readdirSync(join(ROOT, "plugin", "src")).filter((x) => x.endsWith(".ts"))) {
	const src = readFileSync(join(ROOT, "plugin", "src", f), "utf8").replaceAll('from "@wingpulse/core"', 'from "../core/index.ts"');
	if (src.includes("@wingpulse/")) throw new Error(`${f} : import de paquet restant`);
	writeFileSync(join(OUT, "src", f), src);
}
cpSync(join(ROOT, "plugin", "ui"), join(OUT, "ui"), { recursive: true });
cpSync(join(ROOT, "plugin", "plugin.json"), join(OUT, "plugin.json"));
// Helper de l'overlay par-dessus le jeu (npm run overlay:build) : sans lui, le plugin marche, sans cet overlay.
const helper = join(ROOT, "plugin", "overlay-window", "WingPulseOverlay.exe");
if (existsSync(helper)) {
	mkdirSync(join(OUT, "overlay-window"), { recursive: true });
	cpSync(helper, join(OUT, "overlay-window", "WingPulseOverlay.exe"));
} else process.stdout.write("helper d'overlay absent (npm run overlay:build) : overlay par-dessus le jeu indisponible\n");
writeFileSync(join(OUT, "package.json"), JSON.stringify({ type: "module", private: true }, null, "\t") + "\n");
process.stdout.write(`plugin empaqueté dans ${OUT}\n`);
