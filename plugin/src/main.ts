// SPDX-License-Identifier: MPL-2.0
// Point d'entrée, lancé par l'appli (`plugin.json`). Vérifie Node ≥ 24 et ses droits (`/api/v1/access/me`), puis
// lit le flux de l'appli et sert la page locale. Arrêt propre (code 0) avec un message clair si une condition manque.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotFromState } from "./app-state.ts";
import { GroupEngine } from "./engine.ts";
import { AppStream } from "./sse.ts";
import { checkAccess } from "./access.ts";
import { reasonOf, runCommand } from "./commands.ts";
import { readMemo, writeMemo } from "./memo.ts";
import { SdLink, runCall } from "./sd-link.ts";
import { sdStatus } from "./sd-status.ts";
import { GameWindow } from "./game-window.ts";
import { StreamController } from "./stream.ts";
import { appOrigins, startUiServer } from "./ui-server.ts";
import { UpdateChecker } from "./update.ts";

function quit(message: string): never {
	process.stderr.write(`${message}\n`);
	process.exit(0); // arrêt voulu : l'appli ne relance pas
}

async function main(): Promise<void> {
	const major = Number(process.versions.node.split(".")[0]);
	if (!(major >= 24)) quit(`Node ${process.versions.node} : il faut Node 24 ou plus.`);
	const url = process.env.SC_TELEMETRY_URL;
	const token = process.env.SC_TELEMETRY_TOKEN;
	if (!url || !token) quit("Lancé hors de l'appli : SC_TELEMETRY_URL et SC_TELEMETRY_TOKEN manquent.");
	// Port de la page : choisi par l'appli à chaque lancement (`"page": {}`, contrat 1.16.0), donné dans
	// SC_TELEMETRY_PAGE_PORT ; deux plugins ne se disputent jamais un port. Hors de l'appli : 2e argument, sinon libre (0).
	const port = Number(process.env.SC_TELEMETRY_PAGE_PORT ?? process.argv[2] ?? 0);
	if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535))) quit("Port de la page locale invalide.");

	const r = await fetch(new URL("/api/v1/access/me", url), { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
	if (!r || !r.ok) quit("L'appli ne répond pas à /api/v1/access/me.");
	const refusal = checkAccess(await r.json().catch(() => null));
	if (refusal) quit(`Droits refusés : ${refusal}.`);

	// Dernier relais saisi, gardé dans le dossier de données que l'appli donne au plugin.
	const dataDir = process.env.SC_TELEMETRY_DATA_DIR;
	const memo = readMemo(dataDir);
	const engine = new GroupEngine({
		lastHost: memo.lastHost,
		onLastHost: (host) => {
			memo.lastHost = host;
			writeMemo(dataDir, memo);
		},
		profile: memo.nick ? { nick: memo.nick, role: memo.role } : null,
		onProfile: (p) => {
			memo.nick = p.nick;
			memo.role = p.role;
			writeMemo(dataDir, memo);
		},
		lastOrg: memo.lastOrg,
		squads: memo.squads,
		templates: memo.templates,
		onTemplates: (t) => {
			memo.templates = t;
			writeMemo(dataDir, memo);
		},
		onSquads: (s) => {
			memo.squads = s;
			writeMemo(dataDir, memo);
		},
		onLastOrg: (org) => {
			memo.lastOrg = org;
			writeMemo(dataDir, memo);
		},
	});
	// Mises à jour : version de `plugin.json`, lue sur le relais connu ; rien n'est téléchargé.
	const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "plugin.json"), "utf8")) as { version?: unknown };
	const updates = new UpdateChecker({
		current: typeof manifest.version === "string" ? manifest.version : "0.0.0",
		host: () => engine.knownHost,
		auto: memo.updateAuto,
		onAuto: (on) => {
			memo.updateAuto = on;
			writeMemo(dataDir, memo);
		},
	});
	engine.setUpdates(updates);
	updates.start();
	engine.setAppLang(process.env.SC_TELEMETRY_LANG);
	// Extension Stream Deck : appels par l'appli (`plugin.call`), état par un flux à clé sur la page locale.
	const sdLink = new SdLink({ status: () => sdStatus(engine.view()) });
	const stream = new AppStream({
		baseUrl: url,
		token,
		onState: (json) => {
			const s = snapshotFromState(json);
			if (s) engine.setSnapshot(s);
		},
		onStatus: (s) => engine.setAppStatus(s),
		// Commande de la page (onglet 🧩, tablette) : exécutée puis réponse à l'appli, qui la rend à la page.
		onCommand: ({ id, command, args }) => {
			void runCommand(engine, command, args).then(
				(result) => reply(url, token, { id, result }),
				(e: unknown) => reply(url, token, { id, error: reasonOf(e) }),
			);
		},
		// Appel d'un autre outil (extension Stream Deck), seulement les commandes autorisées par `runCall`.
		onCall: ({ id, command, args }) => {
			void runCall(engine, sdLink, command, args).then(
				(result) => reply(url, token, { id, result: result ?? null }),
				(e: unknown) => reply(url, token, { id, error: reasonOf(e) }),
			);
		},
	});
	stream.start();

	const uiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");
	const ui = await startUiServer(engine, { port, uiDir, frameAncestors: appOrigins(url), sdLink }).catch((e: Error) => quit(`Page locale impossible sur le port ${port} : ${e.message}`));
	process.stdout.write(`Page du groupe : http://127.0.0.1:${ui.port}\n`);
	sdLink.setPort(ui.port);
	await announcePage(url, token, ui.port);

	// Overlay de stream : port fixe (OBS garde l'adresse), éteint par défaut ; réglages gardés dans memo.json.
	const overlay = new StreamController({
		settings: memo.stream,
		uiDir,
		game: new GameWindow(join(dirname(fileURLToPath(import.meta.url)), "..", "overlay-window", "WingPulseOverlay.exe")),
		view: () => engine.view(),
		onSave: (s) => {
			memo.stream = s;
			writeMemo(dataDir, memo);
		},
	});
	engine.setStream(overlay);
	await overlay.start();
	const ov = overlay.state();
	if (ov.listening) process.stdout.write(`Overlay de stream : http://127.0.0.1:${ov.port}/\n`);
	else if (ov.error) process.stderr.write(`Overlay de stream : port ${ov.port} déjà pris, à changer dans la page.\n`);

	const stop = () => {
		stream.stop();
		sdLink.closeAll();
		void overlay.stop();
		void engine.leave(false).finally(() => void ui.close().then(() => process.exit(0)));
	};
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
}

/**
 * Annonce la page à l'appli une fois le port lié (contrat de l'appli : `POST /api/v1/plugins/self/page`). Sans elle,
 * pas d'onglet ni de relais vers la tablette. À refaire à chaque lancement : l'appli l'efface à la sortie du processus.
 * Un refus ne bloque pas le groupe : la page reste ouverte en direct sur le PC.
 */
async function announcePage(appUrl: string, token: string, port: number): Promise<void> {
	const r = await fetch(new URL("/api/v1/plugins/self/page", appUrl), {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ port }),
	}).catch(() => null);
	if (r?.ok) return void process.stdout.write("Page annoncée à l'appli (onglet et tablette).\n");
	const why = r ? `${r.status} ${String(((await r.json().catch(() => ({}))) as { error?: unknown }).error ?? "")}`.trim() : "appli injoignable";
	process.stderr.write(`Page non annoncée à l'appli (${why}) : pas d'onglet ni de tablette, la page reste ouverte sur ce PC.\n`);
}

/** Réponse à une commande de la page (`POST /api/v1/plugins/self/reply`). Perdue si l'appli ne répond pas : la page verra un délai dépassé. */
async function reply(appUrl: string, token: string, body: { id: string; result: unknown } | { id: string; error: string }): Promise<void> {
	await fetch(new URL("/api/v1/plugins/self/reply", appUrl), {
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify(body),
	}).catch(() => null);
}

void main();
