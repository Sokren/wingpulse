#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Déploie le relais Cloudflare sur le domaine de l'org, sans jamais écrire ce domaine dans un fichier suivi par git.
//
//   npm run deploy:cf -- relais.mon-org.example              déploie (wrangler : `wrangler login` ou CLOUDFLARE_API_TOKEN)
//   npm run deploy:cf -- relais.mon-org.example --check      vérifie seulement (wrangler deploy --dry-run, sans compte)
//   npm run deploy:cf -- relais.mon-org.example --announce   exige une annonce (sinon arrêt)
//
// L'annonce signée de la version du plugin est toujours reprise quand elle existe (LATEST_* ou
// docs/releases/latest.json, voir tools/lib/announcement.mjs) : un déploiement ne l'efface jamais par oubli.
// Messages en français ou en anglais (WINGPULSE_LANG, posée par l'installeur, sinon la langue du système).
//
// Le domaine peut aussi venir de RELAY_DOMAIN (GitHub Actions : secret du dépôt). La configuration produite,
// relay/cloudflare/wrangler.deploy.jsonc, est ignorée par git et effacée après le déploiement.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readAnnouncement } from "./lib/announcement.mjs";
import { toolLang } from "./lib/lang.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CF = join(ROOT, "relay", "cloudflare");
const args = process.argv.slice(2);
const domain = args.find((a) => !a.startsWith("--")) ?? process.env.RELAY_DOMAIN ?? "";
const dryRun = args.includes("--check");
const requireAnnounce = args.includes("--announce");
const T = {
	fr: {
		unknown: (o) => `Option inconnue : ${o} (options : --check, --announce).`,
		domain: "Domaine du relais attendu, par exemple relais.mon-org.example (argument ou RELAY_DOMAIN).",
		workersDev: "Jamais d'adresse workers.dev : seulement le domaine de l'org.",
		keep: (k, v) => `wrangler.jsonc : ${k} doit rester à ${v}.`,
		noLogs: "wrangler.jsonc : observability.enabled doit rester à false (aucun journal).",
		noAnnounce: "Aucune annonce : ni LATEST_VERSION / LATEST_SHA256 / LATEST_SIG, ni docs/releases/latest.json.",
		announced: (a) => `Version du plugin annoncée : ${a.version} (${a.sha256.slice(0, 12)}…, signée ; ${a.from})`,
		notAnnounced: "Aucune annonce de version du plugin (docs/releases/latest.json absent).",
		noWrangler: "wrangler introuvable : lance d'abord npm install (ou npm ci).",
		checked: "Essai réussi : la configuration est valide (rien n'a été déployé).",
		deployed: (d) => `Relais déployé : wss://${d}/v1/…`,
	},
	en: {
		unknown: (o) => `Unknown option: ${o} (options: --check, --announce).`,
		domain: "Relay domain expected, for example relay.my-org.example (argument or RELAY_DOMAIN).",
		workersDev: "Never a workers.dev address: only the org's domain.",
		keep: (k, v) => `wrangler.jsonc: ${k} must stay ${v}.`,
		noLogs: "wrangler.jsonc: observability.enabled must stay false (no logs).",
		noAnnounce: "No announcement: neither LATEST_VERSION / LATEST_SHA256 / LATEST_SIG nor docs/releases/latest.json.",
		announced: (a) => `Announced plugin version: ${a.version} (${a.sha256.slice(0, 12)}…, signed; ${a.from})`,
		notAnnounced: "No plugin version announced (docs/releases/latest.json is missing).",
		noWrangler: "wrangler not found: run npm install (or npm ci) first.",
		checked: "Check passed: the configuration is valid (nothing was deployed).",
		deployed: (d) => `Relay deployed: wss://${d}/v1/…`,
	},
}[toolLang()];

const fail = (msg) => {
	process.stderr.write(msg + "\n");
	process.exit(2);
};
// Option inconnue (une faute, un ancien nom comme --essai) : on s'arrête, plutôt que de déployer pour de vrai.
const unknown = args.filter((a) => a.startsWith("-") && !["--check", "--announce"].includes(a));
if (unknown.length) fail(T.unknown(unknown.join(" ")));
// Un nom d'hôte, pas une URL : ni schéma, ni chemin, ni port, jamais workers.dev (spec §8).
if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) fail(T.domain);
if (domain.endsWith(".workers.dev")) fail(T.workersDev);

// wrangler.jsonc (suivi par git) sert de base : seuls la route et les variables changent.
const base = JSON.parse(
	readFileSync(join(CF, "wrangler.jsonc"), "utf8")
		.split("\n")
		.filter((l) => !l.trim().startsWith("//"))
		.join("\n")
		.replace(/,(\s*[}\]])/g, "$1"),
);
const config = { ...base, routes: [{ pattern: domain, custom_domain: true }] };
for (const [k, v] of [["workers_dev", false], ["preview_urls", false], ["logpush", false]]) if (config[k] !== v) fail(T.keep(k, v));
if (config.observability?.enabled !== false) fail(T.noLogs);

// Annonce signée par l'auteur : reprise à chaque déploiement, pour ne jamais l'effacer (tools/lib/announcement.mjs).
let a;
try {
	a = readAnnouncement(ROOT);
} catch (e) {
	fail(e.message);
}
if (a) {
	config.vars = { ...(config.vars ?? {}), LATEST_VERSION: a.version, LATEST_SHA256: a.sha256, LATEST_SIG: a.sig };
	process.stdout.write(T.announced(a) + "\n");
} else if (requireAnnounce) fail(T.noAnnounce);
else process.stdout.write(T.notAnnounced + "\n");

const out = join(CF, "wrangler.deploy.jsonc");
writeFileSync(out, "// Produit par tools/deployer-cloudflare.mjs : ignoré par git, effacé après usage.\n" + JSON.stringify(config, null, "\t") + "\n");
try {
	// wrangler installé par npm (devDependency de relay/cloudflare), lancé par ce même Node, sans shell.
	const wrangler = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
	if (!existsSync(wrangler)) fail(T.noWrangler);
	const wranglerArgs = [wrangler, "deploy", "-c", out];
	if (dryRun) wranglerArgs.push("--dry-run", "--outdir", join(CF, ".wrangler", "essai"));
	execFileSync(process.execPath, wranglerArgs, { cwd: CF, stdio: "inherit" });
	process.stdout.write((dryRun ? T.checked : T.deployed(domain)) + "\n");
} finally {
	rmSync(out, { force: true });
}
