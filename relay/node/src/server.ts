// SPDX-License-Identifier: MPL-2.0
// Relais aveugle pour VPS ou PC : un serveur `ws` autour des règles de core/ (spec §3 et §8).
// Tout en mémoire, rien sur disque, aucun journal applicatif.
// Transport : toujours chiffré dès qu'on sort de la machine. Soit TLS intégré (certificat + clé, TLS 1.3), soit en
// clair sur 127.0.0.1 derrière Caddy (VPS) qui fait le TLS. Écouter en clair sur une autre adresse est refusé, sauf
// déclaration explicite `behindProxy` (Caddy dans un autre conteneur).

import { type IncomingMessage, type Server, createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Duplex } from "node:stream";
import { type RelayAction, type RoomConfig, CLOSE_EXCLUDED, MSG_LEN, RELAY_INFO_PATH, ROOM_PATH, Relay, SUBPROTOCOL, VERSION_PATH, fromHex, hex, parseProtocols, relayInfoBody, versionBody } from "@wingpulse/core";
import { type WebSocket, WebSocketServer } from "ws";

export { SUBPROTOCOL, parseProtocols } from "@wingpulse/core";
export const EMPTY_ROOM_TTL_MS = 15 * 60_000;

export interface RelayServerOptions {
	readonly host?: string;
	readonly port?: number;
	/** Nombre de salons ouverts en même temps (protection contre la saturation). */
	readonly maxRooms?: number;
	/** Horloge en ms (tests). */
	readonly now?: () => number;
	/** TLS intégré (PEM). Sans lui, écoute en clair : boucle locale seulement, ou `behindProxy`. */
	readonly tls?: { readonly cert: string | Buffer; readonly key: string | Buffer };
	/** Un mandataire TLS (Caddy) est devant, sur une autre machine ou un autre conteneur. */
	readonly behindProxy?: boolean;
	/** Dernière version du plugin annoncée sur `GET /v1/version` (sinon 404). */
	readonly latest?: { readonly version: string; readonly sha256: string; readonly sig: string };
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

/** Refuse une configuration qui ferait circuler la jonction en clair sur le réseau. */
export function checkTransport(o: RelayServerOptions): void {
	const host = o.host ?? "127.0.0.1";
	if (!o.tls && !o.behindProxy && !LOOPBACK_HOSTS.has(host)) {
		throw new Error(`écoute en clair sur ${host} refusée : fournir un certificat TLS, ou mettre Caddy devant (behindProxy)`);
	}
}

interface Room {
	readonly relay: Relay;
	readonly sockets: Map<string, WebSocket>;
	emptyTimer: ReturnType<typeof setTimeout> | null;
}

function reject(socket: Duplex, status: 400 | 403 | 404 | 503): void {
	// Aucune raison détaillée : rien qui aide à sonder le relais.
	socket.end(`HTTP/1.1 ${status} ${status === 503 ? "Service Unavailable" : "Refused"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export interface RelayServer {
	readonly server: Server;
	readonly port: number;
	readonly secure: boolean;
	/** Nombre de salons en mémoire (tests, supervision). */
	readonly rooms: () => number;
	close(): Promise<void>;
}

export async function startRelayServer(o: RelayServerOptions = {}): Promise<RelayServer> {
	checkTransport(o);
	const now = o.now ?? (() => Date.now());
	const maxRooms = o.maxRooms ?? 200;
	const rooms = new Map<string, Room>();
	const wss = new WebSocketServer({ noServer: true, maxPayload: MSG_LEN, perMessageDeflate: false, handleProtocols: () => SUBPROTOCOL });

	const forgetLater = (id: string, room: Room) => {
		if (room.sockets.size > 0 || room.emptyTimer) return;
		room.emptyTimer = setTimeout(() => {
			if (room.sockets.size === 0) rooms.delete(id);
		}, EMPTY_ROOM_TTL_MS);
		room.emptyTimer.unref();
	};

	const apply = (room: Room, from: string, act: RelayAction, m: Uint8Array) => {
		switch (act.action) {
			case "diffuser":
			case "transmettre":
				for (const to of act.to) room.sockets.get(hex(to))?.send(m, { binary: true });
				return;
			case "fermer":
				room.sockets.get(from)?.close(act.code);
				return;
			case "executer":
				if (act.op === "exclure") room.sockets.get(hex(act.target))?.close(CLOSE_EXCLUDED);
				return;
			default:
				return; // jeter, accepter, refuser : rien à faire
		}
	};

	async function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
		const match = ROOM_PATH.exec(req.url ?? "");
		if (!match) return reject(socket, 404);
		const hs = parseProtocols(req.headers["sec-websocket-protocol"]);
		if (!hs) return reject(socket, 400);
		const id = match[1]!;
		const nowMs = now();
		let room = rooms.get(id);
		if (!room) {
			if (!hs.create) return reject(socket, 403);
			if (rooms.size >= maxRooms) return reject(socket, 503);
			const cfg: RoomConfig = { roomId: fromHex(id), relayAuth: hs.create.relayAuth, chefEd: hs.pub, expires: hs.create.expires, maxMembers: hs.create.maxMembers };
			room = { relay: new Relay(cfg), sockets: new Map(), emptyTimer: null };
			const verdict = await room.relay.join(hs.pub, hs.t, hs.proof, hs.sig, Math.floor(nowMs / 1000));
			if (verdict.action !== "accepter") return reject(socket, 403);
			if (rooms.has(id)) return reject(socket, 403); // créé entre-temps par un autre
			rooms.set(id, room);
		} else {
			if (hs.create) return reject(socket, 403); // le salon existe déjà : création refusée (spec §3)
			const verdict = await room.relay.join(hs.pub, hs.t, hs.proof, hs.sig, Math.floor(nowMs / 1000));
			if (verdict.action !== "accepter") return reject(socket, 403);
		}
		const r = room;
		if (r.emptyTimer) {
			clearTimeout(r.emptyTimer);
			r.emptyTimer = null;
		}
		wss.handleUpgrade(req, socket, head, (ws) => {
			const k = hex(hs.pub);
			r.sockets.get(k)?.close(1008); // même clé reconnectée : l'ancien socket est remplacé
			r.sockets.set(k, ws);
			ws.on("message", (data, isBinary) => {
				if (!isBinary || !(data instanceof Buffer)) return void ws.close(1008);
				const m = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
				void r.relay.receive(hs.pub, m, now()).then((act) => apply(r, k, act, m));
			});
			ws.on("close", (code) => {
				if (r.sockets.get(k) !== ws) return; // déjà remplacé
				r.sockets.delete(k);
				// 1000 = départ volontaire (« Quitter le groupe ») : le membre repasse par la salle d'attente.
				if (code === 1000) r.relay.leave(hs.pub);
				else r.relay.disconnect(hs.pub);
				forgetLater(id, r);
			});
			ws.on("error", () => ws.terminate());
		});
	}

	const version = o.latest ? versionBody(o.latest.version, o.latest.sha256, o.latest.sig) : null;
	if (o.latest && !version) throw new Error("version annoncée invalide (x.y.z, empreinte SHA-256 et signature de l'auteur en hexa)");
	const info = relayInfoBody();
	const notFound = (req: IncomingMessage, res: import("node:http").ServerResponse) => {
		if (req.method === "GET" && req.url === RELAY_INFO_PATH) {
			res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(info), "cache-control": "no-cache", "x-content-type-options": "nosniff" }).end(info);
			return;
		}
		if (version && req.method === "GET" && req.url === VERSION_PATH) {
			res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(version), "cache-control": "max-age=300", "x-content-type-options": "nosniff" }).end(version);
			return;
		}
		res.writeHead(404, { "Content-Length": "0" }).end();
	};
	const server: Server = o.tls
		? createTlsServer({ cert: o.tls.cert, key: o.tls.key, minVersion: "TLSv1.3" }, notFound)
		: createServer(notFound);
	server.on("upgrade", (req, socket, head) => {
		socket.on("error", () => socket.destroy());
		onUpgrade(req, socket, head).catch(() => reject(socket, 400));
	});
	await new Promise<void>((ok) => server.listen(o.port ?? 0, o.host ?? "127.0.0.1", ok));
	const addr = server.address();
	const port = typeof addr === "object" && addr ? addr.port : 0;

	return {
		server,
		port,
		secure: !!o.tls,
		rooms: () => rooms.size,
		close: () =>
			new Promise<void>((ok) => {
				for (const room of rooms.values()) {
					if (room.emptyTimer) clearTimeout(room.emptyTimer);
					for (const ws of room.sockets.values()) ws.terminate();
				}
				rooms.clear();
				wss.close();
				server.close(() => ok());
			}),
	};
}

