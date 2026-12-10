#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Installation guidée du relais WingPulse sur le compte Cloudflare de l'org (FR / EN) :
//   npm run install:relay                       pose les questions une à une
//   npm run install:relay -- relais.mon-org.fr --check   vérifie tout sans rien déployer ni rien régler
// Sans --fr ni --en, la langue est demandée au début (1 = English, 2 = français, Entrée = English).
// Options : --fr / --en (langue), --check (à blanc), --no-rate-limit (ne pas régler la limitation de débit),
//   --rate-limit-only (relais déjà déployé : seulement la règle de limitation de débit).
//
// Ce que le script fait : vérifie le PC, le nom et le domaine (DNS chez Cloudflare), relie le compte (wrangler login),
// déploie (tools/deployer-cloudflare.mjs), crée la règle de limitation de débit par l'API Cloudflare avec un jeton
// demandé à la personne (tapé dans le terminal, gardé en mémoire le temps de l'appel, jamais écrit), attend le
// certificat, fait jouer un vrai groupe de test (tools/essai-relais.ts), puis résume.
// Ce qu'il ne fait pas : créer le compte, mettre le domaine sur Cloudflare, choisir l'offre (voir le guide).

import { execFileSync, spawnSync } from "node:child_process";
import { promises as dns } from "node:dns";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CF_API = process.env.WINGPULSE_CF_API ?? "https://api.cloudflare.com/client/v4"; // remplaçable pour les essais
const args = process.argv.slice(2);
// Option inconnue (une faute, un ancien nom comme --essai) : on s'arrête, plutôt que de tout déployer pour de vrai.
const OPTIONS = ["--check", "--no-rate-limit", "--rate-limit-only", "--en", "--fr"];
const unknown = args.filter((a) => a.startsWith("-") && !OPTIONS.includes(a));
if (unknown.length) {
	process.stderr.write(`Unknown option / option inconnue : ${unknown.join(" ")}
Options : ${OPTIONS.join(" ")}
`);
	process.exit(2);
}
const dry = args.includes("--check");
const noLimit = args.includes("--no-rate-limit");
const limitOnly = args.includes("--rate-limit-only");
const langFlag = args.includes("--en") ? "en" : args.includes("--fr") ? "fr" : null;
const sysLang = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("fr") ? "fr" : "en";
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

const TEXTS = {
	fr: {
		title: "Installation du relais WingPulse sur Cloudflare",
		dryNote: "Mode essai : rien ne sera déployé ni réglé.",
		step: (n, s) => `\n[${n}/7] ${s}`,
		s1: "Vérification du PC",
		node: (v) => `Node ${v} : il faut Node 24 ou plus (https://nodejs.org). Installe-le, puis relance.`,
		install: "Outils absents : installation (npm install)…",
		installFail: "npm install a échoué : relance-le à la main dans le dossier wingpulse.",
		ok: "OK",
		s2: "Nom du relais",
		askDomain: "Nom du relais (par ex. relais.mon-org.fr) : ",
		badDomain: "Seulement un nom, sans https:// ni /, sur ton domaine (jamais workers.dev).",
		s3: "Domaine chez Cloudflare",
		zone: (z) => `Domaine de l'org : ${z} (serveurs de noms Cloudflare).`,
		notCf: (z, ns) => `${z} n'est pas (encore) chez Cloudflare : serveurs de noms ${ns || "introuvables"}.\nFais l'étape 2 du guide (docs/guides/relais-cloudflare.fr.md), attends l'état « Active », puis relance.`,
		s4: "Compte Cloudflare",
		login: "Connexion à ton compte : ton navigateur va s'ouvrir, connecte-toi puis clique « Allow ».",
		loginFail: "La connexion n'a pas abouti : relance npx wrangler login, puis ce script.",
		s5: "Déploiement",
		deployFail: "Le déploiement a échoué (message ci-dessus). Causes fréquentes : domaine pas encore actif, ou compte différent de celui du domaine.",
		s6: "Limitation de débit",
		limitSkip: "Ignorée. À régler à la main (étape 6 du guide) : 10 requêtes par 10 s et par IP sur ",
		limitAsk: "La régler maintenant ? Il faut un jeton Cloudflare (2 minutes). [O/n] ",
		tokenHow: (z) =>
			"Crée le jeton : https://dash.cloudflare.com/profile/api-tokens → Create Token → Create Custom Token\n" +
			"  Nom : WingPulse limitation de débit\n" +
			"  Permissions : Zone · Zone · Read   et   Zone · Zone WAF · Edit\n" +
			`  Zone Resources : Include · Specific zone · ${z}\n` +
			"  → Continue to summary → Create Token, puis copie-le.\n" +
			"Le jeton n'est écrit nulle part ; tu pourras le supprimer ensuite (même page, Delete).",
		askToken: "Colle le jeton (il ne s'affiche pas) : ",
		tokenBad: "Jeton refusé par Cloudflare (inactif ou mal copié).",
		zoneMissing: (z) => `Le jeton ne voit pas la zone ${z} : vérifie « Zone Resources » et « Zone · Zone · Read ».`,
		otherRule: (d) => `Une autre règle de limitation de débit existe déjà sur ce domaine (« ${d} »). L'offre gratuite n'en permet qu'une. La remplacer ? [o/N] `,
		kept: "Règle existante gardée : la limitation de débit du relais est à régler à la main.",
		limitOk: "Règle créée : 10 requêtes par 10 s et par IP sur le relais, blocage 10 s.",
		limitFail: (m) => `Échec de la règle (${m}). À régler à la main : étape 6 du guide.`,
		s7: "Vérification en ligne",
		waitCert: "Attente du certificat (jusqu'à 5 min)…",
		certLate: "Le relais ne répond pas encore en HTTPS : réessaie dans quelques minutes avec npm run relay:test -- ",
		test: "Groupe de test (3 joueurs simulés) :",
		testFail: "L'essai a échoué (message ci-dessus).",
		done: "Terminé.",
		summary: (d) =>
			`\nAdresse à donner au chef du groupe (à saisir dans la page WingPulse) : ${d}\n` +
			"À faire toi-même :\n" +
			"  - Offre Workers Paid (5 $/mois) dès que l'adresse circule hors d'un petit cercle : Workers & Pages → Plans.\n" +
			"  - Garde la double authentification sur ton compte Cloudflare.\n" +
			"Mettre à jour plus tard : télécharge la nouvelle Release (ou git pull), puis dans son dossier\n" +
			"  npm install, puis npm run deploy:cf -- " + d + "  (la version annoncée aux joueurs suit toute seule)",
		dryDone: "Essai terminé : tout est prêt pour une vraie installation (relance sans --check).",
		yes: /^(o|oui|y|yes)?$/i,
		yesStrict: /^(o|oui|y|yes)$/i,
	},
	en: {
		title: "Installing the WingPulse relay on Cloudflare",
		dryNote: "Dry run: nothing will be deployed or changed.",
		step: (n, s) => `\n[${n}/7] ${s}`,
		s1: "Checking this PC",
		node: (v) => `Node ${v}: Node 24 or later is needed (https://nodejs.org). Install it, then run again.`,
		install: "Tools missing: installing (npm install)…",
		installFail: "npm install failed: run it by hand in the wingpulse folder.",
		ok: "OK",
		s2: "Relay name",
		askDomain: "Relay name (e.g. relay.my-org.com): ",
		badDomain: "Just a name, no https:// or /, on your domain (never workers.dev).",
		s3: "Domain on Cloudflare",
		zone: (z) => `Org domain: ${z} (Cloudflare name servers).`,
		notCf: (z, ns) => `${z} is not on Cloudflare (yet): name servers ${ns || "not found"}.\nDo step 2 of the guide (docs/guides/relais-cloudflare.en.md), wait for “Active”, then run again.`,
		s4: "Cloudflare account",
		login: "Signing in to your account: your browser will open, sign in then click “Allow”.",
		loginFail: "Sign-in did not complete: run npx wrangler login, then this script again.",
		s5: "Deployment",
		deployFail: "Deployment failed (message above). Common causes: domain not active yet, or an account other than the domain's.",
		s6: "Rate limiting",
		limitSkip: "Skipped. Set it by hand (guide, step 6): 10 requests per 10 s per IP on ",
		limitAsk: "Set it now? You need a Cloudflare token (2 minutes). [Y/n] ",
		tokenHow: (z) =>
			"Create the token: https://dash.cloudflare.com/profile/api-tokens → Create Token → Create Custom Token\n" +
			"  Name: WingPulse rate limiting\n" +
			"  Permissions: Zone · Zone · Read   and   Zone · Zone WAF · Edit\n" +
			`  Zone Resources: Include · Specific zone · ${z}\n` +
			"  → Continue to summary → Create Token, then copy it.\n" +
			"The token is never written anywhere; you can delete it afterwards (same page, Delete).",
		askToken: "Paste the token (it is not shown): ",
		tokenBad: "Token refused by Cloudflare (inactive or copied wrong).",
		zoneMissing: (z) => `The token cannot see zone ${z}: check “Zone Resources” and “Zone · Zone · Read”.`,
		otherRule: (d) => `Another rate limiting rule already exists on this domain (“${d}”). The free plan allows only one. Replace it? [y/N] `,
		kept: "Existing rule kept: set the relay's rate limiting by hand.",
		limitOk: "Rule created: 10 requests per 10 s per IP on the relay, 10 s block.",
		limitFail: (m) => `Rule failed (${m}). Set it by hand: guide, step 6.`,
		s7: "Online check",
		waitCert: "Waiting for the certificate (up to 5 min)…",
		certLate: "The relay does not answer over HTTPS yet: try again in a few minutes with npm run relay:test -- ",
		test: "Test group (3 simulated players):",
		testFail: "The test failed (message above).",
		done: "Done.",
		summary: (d) =>
			`\nAddress to give the group lead (to type in the WingPulse page): ${d}\n` +
			"Left for you:\n" +
			"  - Workers Paid plan ($5/month) as soon as the address travels outside a small circle: Workers & Pages → Plans.\n" +
			"  - Keep two-factor authentication on your Cloudflare account.\n" +
			"Update later: download the new release (or git pull), then in its folder\n" +
			"  npm install, then npm run deploy:cf -- " + d + "  (the version announced to players follows on its own)",
		dryDone: "Dry run complete: everything is ready for a real install (run again without --check).",
		yes: /^(o|oui|y|yes)?$/i,
		yesStrict: /^(o|oui|y|yes)$/i,
	},
};
let T = TEXTS[sysLang];

const say = (s) => process.stdout.write(s + "\n");
const fail = (s) => {
	process.stderr.write("\n✖ " + s + "\n");
	process.exit(1);
};
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
let muted = false;
rl._writeToOutput = (s) => {
	if (!muted) process.stdout.write(s);
};
// File de lignes : une réponse tapée (ou collée) d'avance attend sa question. Entrée fermée pendant une question
// (Ctrl+D, ou lancé sans terminal) : on s'arrête au lieu d'attendre.
const lines = [];
const waiting = [];
let closed = false;
rl.on("line", (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)));
rl.on("close", () => {
	closed = true;
	for (const w of waiting.splice(0)) w(null);
});
function nextLine() {
	if (lines.length) return Promise.resolve(lines.shift());
	if (closed) return Promise.resolve(null);
	return new Promise((ok) => waiting.push(ok));
}
async function ask(q) {
	process.stdout.write(q);
	const a = await nextLine();
	if (a === null) {
		process.stdout.write("\n");
		process.exit(130);
	}
	if (!process.stdin.isTTY) process.stdout.write("\n");
	return a.trim();
}
async function askHidden(q) {
	muted = true;
	try {
		return await ask(q);
	} finally {
		muted = false;
		if (process.stdin.isTTY) process.stdout.write("\n");
	}
}
const node = (script, ...a) => spawnSync(process.execPath, [join(ROOT, script), ...a], { cwd: ROOT, stdio: "inherit" }).status === 0;
const wrangler = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");

async function cf(token, method, path, body) {
	const r = await fetch(CF_API + path, {
		method,
		headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	const j = await r.json().catch(() => ({}));
	return { status: r.status, ok: r.ok && j.success !== false, result: j.result, errors: (j.errors ?? []).map((e) => e.message).join(" ; ") || `HTTP ${r.status}` };
}

/** Zone (domaine de l'org) : le plus long suffixe du nom dont les serveurs de noms sont trouvés. */
async function findZone(domain) {
	const labels = domain.split(".");
	for (let i = 1; i < labels.length - 1; i++) {
		const z = labels.slice(i).join(".");
		const ns = await dns.resolveNs(z).catch(() => null);
		if (ns?.length) return { zone: z, ns };
	}
	return { zone: labels.slice(-2).join("."), ns: [] };
}

/** Langue : --fr / --en, sinon demandée (1 = English, 2 = français, Entrée = English). */
async function chooseLang() {
	if (langFlag) return langFlag;
	const def = "1"; // anglais par défaut
	for (;;) {
		const a = (await ask(`Language / Langue : [1] English  [2] Français  (${def}) : `)).toLowerCase() || def;
		if (a === "1" || a === "en") return "en";
		if (a === "2" || a === "fr") return "fr";
	}
}

async function main() {
	const lang = await chooseLang();
	T = TEXTS[lang];
	process.env.WINGPULSE_LANG = lang; // les scripts lancés ensuite (déploiement, essai) parlent la même langue
	say("WingPulse · " + T.title);
	if (dry) say(T.dryNote);

	// 1. PC
	say(T.step(1, T.s1));
	if (!(Number(process.versions.node.split(".")[0]) >= 24)) fail(T.node(process.versions.node));
	if (!existsSync(wrangler)) {
		say(T.install);
		const npm = process.env.npm_execpath;
		const r = npm ? spawnSync(process.execPath, [npm, "install", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "inherit" }) : spawnSync("npm", ["install"], { cwd: ROOT, stdio: "inherit", shell: true });
		if (r.status !== 0 || !existsSync(wrangler)) fail(T.installFail);
	}
	say("✔ " + T.ok);

	// 2. Nom
	say(T.step(2, T.s2));
	let domain = args.find((a) => !a.startsWith("--")) ?? "";
	while (!DOMAIN_RE.test(domain) || domain.endsWith(".workers.dev")) {
		if (domain) say(T.badDomain);
		domain = (await ask(T.askDomain)).toLowerCase();
	}
	say("✔ " + domain);

	// 3. Domaine chez Cloudflare (DNS public : aucune connexion nécessaire)
	say(T.step(3, T.s3));
	const { zone, ns } = await findZone(domain);
	if (!ns.some((n) => n.toLowerCase().endsWith(".ns.cloudflare.com"))) fail(T.notCf(zone, ns.join(", ")));
	say("✔ " + T.zone(zone));

	if (limitOnly) {
		say(T.step(6, T.s6));
		await rateLimit(domain, zone);
		return;
	}

	// 4. Compte
	say(T.step(4, T.s4));
	if (!dry) {
		const who = spawnSync(process.execPath, [wrangler, "whoami"], { cwd: join(ROOT, "relay", "cloudflare"), encoding: "utf8" });
		if (who.status !== 0 || /not authenticated|Not logged in/i.test(who.stdout + who.stderr)) {
			say(T.login);
			if (spawnSync(process.execPath, [wrangler, "login"], { cwd: join(ROOT, "relay", "cloudflare"), stdio: "inherit" }).status !== 0) fail(T.loginFail);
		}
	}
	say("✔ " + T.ok);

	// 5. Déploiement (essai à blanc d'abord)
	say(T.step(5, T.s5));
	if (!node("tools/deployer-cloudflare.mjs", domain, "--check")) fail(T.deployFail);
	if (!dry && !node("tools/deployer-cloudflare.mjs", domain)) fail(T.deployFail);

	// 6. Limitation de débit (API Cloudflare, jeton demandé)
	say(T.step(6, T.s6));
	if (dry || noLimit) say(T.limitSkip + domain + ".");
	else if (!T.yes.test(await ask(T.limitAsk))) say(T.limitSkip + domain + ".");
	else await rateLimit(domain, zone);

	// 7. En ligne
	say(T.step(7, T.s7));
	if (dry) {
		say(T.dryDone);
		return;
	}
	say(T.waitCert);
	const end = Date.now() + 5 * 60_000;
	let up = false;
	while (!up && Date.now() < end) {
		up = await fetch(`https://${domain}/v1/relay`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
		if (!up) await new Promise((r) => setTimeout(r, 10_000));
	}
	if (!up) say(T.certLate + domain);
	else {
		say(T.test);
		if (!node("tools/essai-relais.ts", domain)) say(T.testFail);
	}
	say("\n✔ " + T.done + T.summary(domain));
}

async function rateLimit(domain, zone) {
	say(T.tokenHow(zone));
	let token = await askHidden(T.askToken);
	try {
		const v = await cf(token, "GET", "/user/tokens/verify");
		if (!v.ok || v.result?.status !== "active") return say("✖ " + T.tokenBad);
		const z = await cf(token, "GET", `/zones?name=${encodeURIComponent(zone)}`);
		const zoneId = z.ok && Array.isArray(z.result) ? z.result[0]?.id : null;
		if (!zoneId) return say("✖ " + T.zoneMissing(zone));
		const path = `/zones/${zoneId}/rulesets/phases/http_ratelimit/entrypoint`;
		const cur = await cf(token, "GET", path);
		const mine = `WingPulse : relais ${domain}`;
		const others = (cur.ok ? (cur.result?.rules ?? []) : []).filter((r) => r.description !== mine);
		if (others.length && !T.yesStrict.test(await ask(T.otherRule(others[0].description || others[0].expression)))) return say(T.kept);
		// Offre gratuite : période et blocage de 10 s, compteur par IP (et par centre de données, imposé par l'API).
		const rule = {
			description: mine,
			expression: `(http.host eq "${domain}")`,
			action: "block",
			ratelimit: { characteristics: ["cf.colo.id", "ip.src"], period: 10, requests_per_period: 10, mitigation_timeout: 10 },
			enabled: true,
		};
		const put = await cf(token, "PUT", path, { rules: [rule] });
		say(put.ok ? "✔ " + T.limitOk : "✖ " + T.limitFail(put.errors));
	} catch (e) {
		say("✖ " + T.limitFail(e.message));
	} finally {
		token = "";
	}
}

main()
	.catch((e) => fail(e.message))
	.finally(() => rl.close());
