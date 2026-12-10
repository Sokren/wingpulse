// SPDX-License-Identifier: MPL-2.0
// Transport chiffré : TLS 1.3 intégré au relais, refus du clair hors boucle locale, adresses wss:// côté client.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChefSession, MemberSession, hex, relayUrl } from "@wingpulse/core";
import WebSocket from "ws";
import { SUBPROTOCOL, checkTransport, startRelayServer } from "../src/server.ts";

function openssl(): boolean {
	try {
		execFileSync("openssl", ["version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

test("client : toujours wss://, le clair seulement vers la machine elle-même et sur demande", () => {
	const room = new Uint8Array(16);
	assert.match(relayUrl("relais.mon-org.example", room), /^wss:\/\/relais\.mon-org\.example\/v1\/0{32}$/);
	assert.match(relayUrl("relais.mon-org.example", room, { allowLoopbackPlaintext: true }), /^wss:/);
	assert.match(relayUrl("127.0.0.1:8787", room), /^wss:/);
	assert.match(relayUrl("127.0.0.1:8787", room, { allowLoopbackPlaintext: true }), /^ws:\/\/127\.0\.0\.1:8787\//);
	assert.throws(() => relayUrl("relais.example/../x", room));
});

test("relais : écoute en clair hors boucle locale refusée", () => {
	assert.throws(() => checkTransport({ host: "0.0.0.0" }), /refusée/);
	assert.throws(() => checkTransport({ host: "192.168.1.10" }), /refusée/);
	assert.doesNotThrow(() => checkTransport({ host: "127.0.0.1" }));
	assert.doesNotThrow(() => checkTransport({ host: "0.0.0.0", behindProxy: true }));
	assert.doesNotThrow(() => checkTransport({ host: "0.0.0.0", tls: { cert: "x", key: "y" } }));
});

test("relais en TLS 1.3 : jonction chiffrée, le clair est refusé", { skip: !openssl() && "openssl absent" }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "relais-tls-"));
	try {
		const key = join(dir, "key.pem");
		const cert = join(dir, "cert.pem");
		execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1",
			"-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
		const relay = await startRelayServer({ host: "127.0.0.1", port: 0, tls: { cert: readFileSync(cert), key: readFileSync(key) } });
		try {
			assert.equal(relay.secure, true);
			const chef = await ChefSession.create({ host: `127.0.0.1:${relay.port}`, nowS: Math.floor(Date.now() / 1000), maxMembers: 4 });
			const cfg = await chef.roomConfig();
			const j = await MemberSession.forChef(chef).joinParams(Math.floor(Date.now() / 1000));
			const protocols = [SUBPROTOCOL, `pub.${hex(j.pub)}`, `t.${j.t}`, `proof.${hex(j.proof)}`, `sig.${hex(j.sig)}`, `create.${hex(cfg.relayAuth)}.${cfg.expires}.4`];
			const url = relayUrl(chef.invitation.host, cfg.roomId);
			assert.ok(url.startsWith("wss://"));

			// Certificat de test accepté explicitement : TLS 1.3 négocié.
			const ws = new WebSocket(url, protocols, { ca: readFileSync(cert) });
			await new Promise<void>((ok, ko) => {
				ws.once("open", () => ok());
				ws.once("error", ko);
			});
			const sock = (ws as unknown as { _socket: import("node:tls").TLSSocket })._socket;
			assert.equal(sock.getProtocol(), "TLSv1.3");
			assert.equal(relay.rooms(), 1);
			ws.close();

			// Certificat inconnu : la connexion échoue (pas d'acceptation silencieuse).
			await assert.rejects(new Promise((ok, ko) => {
				const bad = new WebSocket(url, protocols);
				bad.once("open", ok);
				bad.once("error", ko);
			}));

			// Le clair vers le port TLS échoue.
			await assert.rejects(new Promise((ok, ko) => {
				const plain = new WebSocket(url.replace("wss://", "ws://"), protocols);
				plain.once("open", ok);
				plain.once("error", ko);
			}));
		} finally {
			await relay.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
