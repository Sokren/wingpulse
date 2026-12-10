#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Lancement : `node relay/node/src/main.ts`. Variables :
//   RELAY_HOST (127.0.0.1 par défaut), RELAY_PORT (8787), RELAY_MAX_ROOMS (200) ;
//   RELAY_TLS_CERT et RELAY_TLS_KEY : chemins PEM pour le TLS intégré (PC du chef sans Caddy) ;
//   RELAY_BEHIND_PROXY=1 : écoute en clair sur une autre adresse que 127.0.0.1, parce que Caddy est devant ;
//   RELAY_LATEST_VERSION (x.y.z), RELAY_LATEST_SHA256 et RELAY_LATEST_SIG : dernière version du plugin, signée par
//   l'auteur (notes de version), annoncée sur GET /v1/version. Les trois ensemble, sinon le relais refuse de démarrer.
// Sans TLS ni mandataire, seule la boucle locale est acceptée. Une seule ligne écrite au démarrage, aucune ensuite.
import { readFileSync } from "node:fs";
import { startRelayServer } from "./server.ts";

const port = Number(process.env.RELAY_PORT ?? 8787);
const host = process.env.RELAY_HOST ?? "127.0.0.1";
const maxRooms = Number(process.env.RELAY_MAX_ROOMS ?? 200);
if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(maxRooms) || maxRooms < 1) {
	process.stderr.write("RELAY_PORT ou RELAY_MAX_ROOMS invalide\n");
	process.exit(2);
}
const certPath = process.env.RELAY_TLS_CERT;
const keyPath = process.env.RELAY_TLS_KEY;
if (!!certPath !== !!keyPath) {
	process.stderr.write("RELAY_TLS_CERT et RELAY_TLS_KEY vont ensemble\n");
	process.exit(2);
}
const tls = certPath && keyPath ? { cert: readFileSync(certPath), key: readFileSync(keyPath) } : undefined;
const relay = await startRelayServer({ host, port, maxRooms, behindProxy: process.env.RELAY_BEHIND_PROXY === "1", ...(tls ? { tls } : {}),
	...(process.env.RELAY_LATEST_VERSION ? { latest: { version: process.env.RELAY_LATEST_VERSION, sha256: process.env.RELAY_LATEST_SHA256 ?? "", sig: process.env.RELAY_LATEST_SIG ?? "" } } : {}) }).catch(
	(e: Error) => {
		process.stderr.write(`${e.message}\n`);
		process.exit(2);
	},
);
process.stdout.write(`relais à l'écoute sur ${relay.secure ? "wss" : "ws"}://${host}:${relay.port}\n`);
const stop = () => void relay.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
