// SPDX-License-Identifier: MPL-2.0
// Serveur de l'overlay de stream : sur son propre port, fixe, pour qu'OBS garde la
// même adresse. Lecture seule : la page OBS et ses lignes, rien d'autre (aucune commande, aucun jeton, aucune clé).
// 127.0.0.1 seulement, `Host` strict (contre le DNS rebinding), aucun CORS, aucun cadre.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import type { OverlayLook, OverlayRow } from "./overlay.ts";

export const OVERLAY_CSP = [
	"default-src 'none'",
	"script-src 'self'",
	"style-src 'self'",
	"img-src 'self'",
	"connect-src 'self'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'none'",
].join("; ");

const HEADERS = {
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
	"cross-origin-opener-policy": "same-origin",
	"cross-origin-resource-policy": "same-origin",
	"content-security-policy": OVERLAY_CSP,
};

const STATIC: Record<string, [string, string]> = {
	"/": ["index.html", "text/html; charset=utf-8"],
	"/overlay.js": ["overlay.js", "text/javascript; charset=utf-8"],
	"/overlay.css": ["overlay.css", "text/css; charset=utf-8"],
};

export interface OverlayServer {
	readonly port: number;
	close(): Promise<void>;
}

/** `uiDir` : dossier `ui/` du plugin (la page OBS est dans `ui/overlay/`). Rejette avec l'erreur de `listen` (EADDRINUSE…). */
export async function startOverlayServer(o: { port: number; uiDir: string; rows: () => OverlayRow[]; look: () => OverlayLook }): Promise<OverlayServer> {
	const files = new Map(Object.entries(STATIC).map(([path, [file, type]]) => [path, { body: readFileSync(join(o.uiDir, "overlay", file)), type }]));
	// Empreinte de la page OBS : la page la compare à chaque lecture et se recharge si elle change (OBS garderait
	// sinon l'ancienne page en mémoire après une mise à jour du plugin).
	const hash = createHash("sha256");
	for (const f of files.values()) hash.update(f.body);
	const v = hash.digest("hex").slice(0, 12);
	let port = o.port;
	const send = (res: ServerResponse, status: number, body: string | Buffer, type = "application/json; charset=utf-8") => {
		res.writeHead(status, { ...HEADERS, "content-type": type, "content-length": Buffer.byteLength(body) }).end(body);
	};
	const handle = (req: IncomingMessage, res: ServerResponse) => {
		if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return send(res, 403, "{}");
		if (req.method !== "GET") return send(res, 405, "{}");
		const path = (req.url ?? "/").split("?")[0]!;
		if (path === "/api/overlay") return send(res, 200, JSON.stringify({ v, rows: o.rows(), look: o.look() }));
		const f = files.get(path);
		if (f) return send(res, 200, f.body, f.type);
		send(res, 404, "{}");
	};
	const server = createServer((req, res) => {
		try {
			handle(req, res);
		} catch {
			if (!res.headersSent) send(res, 500, "{}");
		}
	});
	await new Promise<void>((ok, ko) => {
		server.once("error", ko);
		server.listen(o.port, "127.0.0.1", ok);
	});
	const addr = server.address();
	port = typeof addr === "object" && addr ? addr.port : o.port;
	return { port, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}
