#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Fabrique le zip à donner aux testeurs : dist/WingPulse-<version>.zip (dossier `WingPulse/` prêt à déposer dans le dossier
// `plugins` de l'appli + README.txt FR / EN) et son empreinte SHA-256 dans dist/WingPulse-<version>.zip.sha256.txt.
// Zip écrit ici même (Node seul, aucune dépendance) ; dates fixes : même contenu → même zip → même empreinte.
// Usage : node tools/zip-plugin.mjs [dossier de sortie]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = resolve(process.argv[2] ?? join(ROOT, "dist"));
const { version } = JSON.parse(readFileSync(join(ROOT, "plugin", "plugin.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version invalide : ${version}`);
const NAME = `WingPulse-${version}`;

// 1. Le dossier du plugin, par l'empaqueteur habituel (le même que celui testé sous node --permission).
const stage = join(ROOT, "dist", "zip-tmp");
rmSync(stage, { recursive: true, force: true });
execFileSync(process.execPath, [join(ROOT, "tools", "package-plugin.mjs"), join(stage, "WingPulse")], { stdio: "ignore" });

const README = `WingPulse ${version}
====================

FRANÇAIS

WingPulse est un plugin de l'appli SC Telemetry Deck. Il partage tes vitaux (santé en paliers, posture) avec les
joueurs de ton groupe, chiffrés de bout en bout. Il ne lit que tes propres données, en lecture seule.

Il te faut :
  - l'appli SC Telemetry Deck 0.4.0 ou plus ;
  - la version portable de l'appli (elle contient Node), ou Node 24 ou plus récent installé sur ton PC.

Installation :
  1. Vérifie l'empreinte du zip (voir plus bas) avec celle des notes de version.
  2. Ferme l'appli.
  3. À côté du lanceur de l'appli (« SC Telemetry Web.cmd » ou le .exe), crée un dossier « plugins » s'il n'existe pas.
  4. Copie le dossier « WingPulse » de ce zip dans « plugins » (tu obtiens plugins\\WingPulse\\plugin.json).
  5. Lance l'appli, onglet Plugins : WingPulse apparaît, lis ce qu'il demande et active-le.
  6. Ouvre son onglet : crée un groupe (chef) ou colle le lien d'invitation reçu.

Vérifier l'empreinte (PowerShell, dans le dossier du zip) :
  Get-FileHash ${NAME}.zip -Algorithm SHA256

Mise à jour : ferme l'appli, remplace le dossier plugins\\WingPulse (garde son sous-dossier « data »), relance et
réactive le plugin (l'appli redemande ton accord à chaque changement).

Désinstallation : supprime le dossier plugins\\WingPulse.

Fourni tel quel, sans garantie ni support (MPL 2.0). Non affilié à Cloud Imperium Games.
Ce que WingPulse fait et ne fera jamais : docs/charte/charte.md dans le dépôt.


ENGLISH

WingPulse is a plugin for the SC Telemetry Deck app. It shares your vitals (health in steps, stance) with the players
of your group, end-to-end encrypted. It only reads your own data, read-only.

You need:
  - the SC Telemetry Deck app, 0.4.0 or later;
  - the portable app (it ships Node), or Node 24 or newer installed on your PC.

Install:
  1. Check the zip fingerprint (see below) against the one in the release notes.
  2. Close the app.
  3. Next to the app launcher ("SC Telemetry Web.cmd" or the .exe), create a "plugins" folder if there is none.
  4. Copy the "WingPulse" folder of this zip into "plugins" (you get plugins\\WingPulse\\plugin.json).
  5. Start the app, Plugins tab: WingPulse shows up; read what it asks for and enable it.
  6. Open its tab: create a group (lead) or paste the invite link you received.

Check the fingerprint (PowerShell, in the zip's folder):
  Get-FileHash ${NAME}.zip -Algorithm SHA256

Update: close the app, replace the plugins\\WingPulse folder (keep its "data" subfolder), restart and enable the plugin
again (the app asks for your approval after every change).

Uninstall: delete the plugins\\WingPulse folder.

Provided as is, with no warranty and no support (MPL 2.0). Not affiliated with Cloud Imperium Games.
What WingPulse does and will never do: docs/charte/charte.md in the repository.
`.replaceAll("\n", "\r\n");

// 2. Les entrées du zip : README puis WingPulse/… (dossier data/ vide laissé de côté : l'appli le crée).
const entries = [{ name: "README.txt", data: Buffer.from("﻿" + README, "utf8") /* BOM : accents lus partout sous Windows */ }];
const walk = (dir) => {
	for (const f of readdirSync(dir).sort()) {
		const p = join(dir, f);
		if (statSync(p).isDirectory()) walk(p);
		else entries.push({ name: relative(stage, p).split(sep).join("/"), data: readFileSync(p) });
	}
};
walk(join(stage, "WingPulse"));

// 3. Écriture du zip (deflate, UTF-8, date fixe 1980-01-01 00:00).
const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1;
const locals = [], centrals = [];
let offset = 0;
for (const e of entries) {
	const name = Buffer.from(e.name, "utf8");
	const packed = deflateRawSync(e.data, { level: 9 });
	const crc = crc32(e.data);
	const head = Buffer.alloc(30);
	head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
	head.writeUInt16LE(DOS_TIME, 10); head.writeUInt16LE(DOS_DATE, 12); head.writeUInt32LE(crc, 14);
	head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(e.data.length, 22); head.writeUInt16LE(name.length, 26);
	locals.push(head, name, packed);
	const cen = Buffer.alloc(46);
	cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
	cen.writeUInt16LE(8, 10); cen.writeUInt16LE(DOS_TIME, 12); cen.writeUInt16LE(DOS_DATE, 14); cen.writeUInt32LE(crc, 16);
	cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(e.data.length, 24); cen.writeUInt16LE(name.length, 28);
	cen.writeUInt32LE(offset, 42);
	centrals.push(cen, name);
	offset += head.length + name.length + packed.length;
}
const cdSize = centrals.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...locals, ...centrals, end]);

mkdirSync(OUT_DIR, { recursive: true });
const zipPath = join(OUT_DIR, `${NAME}.zip`);
writeFileSync(zipPath, zip);
const sha = createHash("sha256").update(zip).digest("hex").toUpperCase();
writeFileSync(join(OUT_DIR, `${NAME}.zip.sha256.txt`), `${sha}  ${NAME}.zip\r\n`);
rmSync(stage, { recursive: true, force: true });
process.stdout.write(`${zipPath}\n${entries.length} fichiers, ${(zip.length / 1024).toFixed(0)} Ko\nSHA-256 ${sha}\n`);
