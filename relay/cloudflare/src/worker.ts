// SPDX-License-Identifier: MPL-2.0
// Relais aveugle sur Cloudflare : un Worker trie les requêtes, puis un Durable Object par salon (`idFromName(room_id)`)
// tient les sockets en Hibernation. Aucun `ctx.storage`, aucun `console.log`, aucune donnée écrite.
// Déploiement par l'org, sur son domaine (jamais `workers.dev`) : voir DEPLOIEMENT.md.

import { RELAY_INFO_PATH, ROOM_PATH, SUBPROTOCOL, VERSION_PATH, parseProtocols, relayInfoBody, versionBody } from "@wingpulse/core";
import { type HSocket, type HState, RoomHost } from "./room.ts";

// Types du runtime Cloudflare réduits à ce qui sert ici (pas de dépendance à @cloudflare/workers-types).
interface DurableObjectStub {
	fetch(req: Request): Promise<Response>;
}
interface DurableObjectNamespace {
	idFromName(name: string): unknown;
	get(id: unknown): DurableObjectStub;
}
interface Env {
	readonly ROOMS: DurableObjectNamespace;
	/** Dernière version du plugin et empreinte de son zip (variables de `wrangler.local.jsonc`) ; absentes → 404. */
	readonly LATEST_VERSION?: string;
	readonly LATEST_SHA256?: string;
	/** Signature de l'auteur sur version + empreinte (`core/src/announce.ts`) ; sans elle, pas d'annonce. */
	readonly LATEST_SIG?: string;
}
declare const WebSocketPair: new () => { 0: HSocket; 1: HSocket };

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Refus sans détail (spec §3) : rien qui aide à sonder le relais. */
const refuse = (status: number): Response => new Response(null, { status });

export default {
	async fetch(req: Request, env: Env): Promise<Response> {
		const url = new URL(req.url);
		if (url.pathname === RELAY_INFO_PATH && !url.search && req.method === "GET") {
			if (url.protocol !== "https:" && !LOCAL_HOSTS.has(url.hostname)) return refuse(403);
			return new Response(relayInfoBody(), { headers: { "content-type": "application/json", "cache-control": "no-cache", "x-content-type-options": "nosniff" } });
		}
		if (url.pathname === VERSION_PATH && !url.search && req.method === "GET") {
			if (url.protocol !== "https:" && !LOCAL_HOSTS.has(url.hostname)) return refuse(403);
			const body = versionBody(env.LATEST_VERSION, env.LATEST_SHA256, env.LATEST_SIG);
			return body
				? new Response(body, { headers: { "content-type": "application/json", "cache-control": "max-age=300", "x-content-type-options": "nosniff" } })
				: refuse(404);
		}
		const m = ROOM_PATH.exec(url.pathname);
		if (!m || url.search) return refuse(404);
		// Jamais en clair hors de la machine (spec §8) : `wrangler dev` seul a le droit de passer en http.
		if (url.protocol !== "https:" && !LOCAL_HOSTS.has(url.hostname)) return refuse(403);
		if (req.method !== "GET" || req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return refuse(400);
		// Contrôle de forme avant de réveiller un Durable Object (chaque réveil est une requête facturée).
		if (!parseProtocols(req.headers.get("Sec-WebSocket-Protocol"))) return refuse(400);
		return env.ROOMS.get(env.ROOMS.idFromName(m[1]!)).fetch(req);
	},
};

/** Un salon. Le constructeur rejoue à chaque réveil d'hibernation : `RoomHost` relit alors les pièces jointes. */
export class RelayRoom {
	readonly #host: RoomHost;

	constructor(ctx: HState, _env: Env) {
		this.#host = new RoomHost(ctx, () => Date.now());
	}

	async fetch(req: Request): Promise<Response> {
		const m = ROOM_PATH.exec(new URL(req.url).pathname);
		const hs = parseProtocols(req.headers.get("Sec-WebSocket-Protocol"));
		if (!m || !hs) return refuse(400);
		const pair = new WebSocketPair();
		const status = await this.#host.join(m[1]!, hs, pair[1]);
		if (status !== 101) return refuse(status);
		return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": SUBPROTOCOL } } as ResponseInit);
	}

	webSocketMessage(ws: HSocket, message: ArrayBuffer | string): Promise<void> {
		return this.#host.message(ws, message);
	}

	webSocketClose(ws: HSocket, code: number): void {
		this.#host.close(ws, code);
	}

	webSocketError(ws: HSocket): void {
		this.#host.close(ws);
	}
}
