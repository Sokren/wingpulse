#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Annonce de mise à jour signée (outil de l'auteur seulement).
//
//   npm run announce:key      crée la paire de clés une fois : la clé privée va dans un fichier HORS du dépôt
//                            (~/.wingpulse/annonce-cle.txt, ou WINGPULSE_ANNONCE_CLE), la publique dans
//                            plugin/src/update-key.ts (suivie par git). Refuse d'écraser une clé existante.
//   npm run announce          après npm run plugin:zip : signe « version + empreinte du zip » et écrit
//                            dist/WingPulse-<version>.annonce.json et docs/releases/latest.json (suivi par git, donc dans
//                            chaque zip de Release) : npm run deploy:cf et l'installeur le reprennent tout seuls.
//
// Perdre la clé privée = plus aucune annonce possible sans publier un plugin avec une nouvelle clé publique.
// Garde une copie de la clé privée dans ton gestionnaire de mots de passe.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fromHex, hex, signAnnouncement, signingKeyFromSeed, verifyAnnouncement } from "../core/src/index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEY_FILE = process.env.WINGPULSE_ANNONCE_CLE ?? join(homedir(), ".wingpulse", "annonce-cle.txt");
const PUB_FILE = join(ROOT, "plugin", "src", "update-key.ts");
const fail = (msg) => {
	process.stderr.write("✖ " + msg + "\n");
	process.exit(2);
};

async function makeKey() {
	if (existsSync(KEY_FILE)) fail(`Une clé existe déjà : ${KEY_FILE}. Je ne l'écrase pas (les plugins déjà livrés en dépendent).`);
	if (resolve(KEY_FILE).startsWith(ROOT)) fail("La clé privée ne doit jamais être dans le dossier du projet.");
	const seed = crypto.getRandomValues(new Uint8Array(32));
	const key = await signingKeyFromSeed(seed);
	mkdirSync(dirname(KEY_FILE), { recursive: true });
	writeFileSync(KEY_FILE, hex(seed) + "\n", { mode: 0o600 });
	seed.fill(0);
	writeFileSync(
		PUB_FILE,
		"// SPDX-License-Identifier: MPL-2.0\n" +
			"// Clé publique Ed25519 de l'auteur : seules les annonces de mise à jour signées par sa clé privée sont affichées.\n" +
			"// Produite par `npm run announce:key` ; ne pas modifier à la main.\n" +
			`export const UPDATE_PUBLIC_KEY = "${hex(key.pub)}";\n`,
	);
	process.stdout.write(`✔ Clé privée : ${KEY_FILE}\n  Copie-la dans ton gestionnaire de mots de passe : sans elle, plus aucune annonce.\n`);
	process.stdout.write(`✔ Clé publique : plugin/src/update-key.ts (${hex(key.pub).slice(0, 16)}…)\n`);
}

async function signRelease() {
	if (!existsSync(KEY_FILE)) fail(`Clé privée introuvable : ${KEY_FILE} (npm run announce:key, ou WINGPULSE_ANNONCE_CLE).`);
	const seedHex = readFileSync(KEY_FILE, "utf8").trim();
	if (!/^[0-9a-f]{64}$/.test(seedHex)) fail(`Clé privée illisible : ${KEY_FILE}.`);
	const key = await signingKeyFromSeed(fromHex(seedHex));
	const pub = (readFileSync(PUB_FILE, "utf8").match(/"([0-9a-f]{64})"/) ?? [])[1];
	if (pub !== hex(key.pub)) fail("La clé privée ne correspond pas à plugin/src/update-key.ts : les plugins refuseraient l'annonce.");
	const version = JSON.parse(readFileSync(join(ROOT, "plugin", "plugin.json"), "utf8")).version;
	const shaFile = join(ROOT, "dist", `WingPulse-${version}.zip.sha256.txt`);
	if (!existsSync(shaFile)) fail(`${shaFile} introuvable : lance d'abord npm run plugin:zip.`);
	const sha256 = (readFileSync(shaFile, "utf8").match(/\b[0-9a-fA-F]{64}\b/) ?? [""])[0].toLowerCase();
	if (!sha256) fail(`Empreinte illisible dans ${shaFile}.`);
	const sig = await signAnnouncement(key, version, sha256);
	if (!(await verifyAnnouncement(key.pub, version, sha256, sig))) fail("Signature non vérifiable.");
	const out = join(ROOT, "dist", `WingPulse-${version}.annonce.json`);
	const body = JSON.stringify({ version, sha256, sig }, null, "\t") + "\n";
	writeFileSync(out, body);
	writeFileSync(join(ROOT, "docs", "releases", "latest.json"), body);
	process.stdout.write(
		`✔ Annonce signée : ${out}\n  et docs/releases/latest.json (à commiter avec la Release)\n` +
			"  À mettre dans les notes de version (pour les orgs qui déploient leur relais) :\n" +
			`  LATEST_VERSION=${version}\n  LATEST_SHA256=${sha256}\n  LATEST_SIG=${sig}\n`,
	);
}

const cmd = process.argv[2];
if (cmd === "key") await makeKey();
else if (cmd === "sign") await signRelease();
else fail("Usage : node tools/annonce.mjs key | sign");
