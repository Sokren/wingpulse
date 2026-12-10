// SPDX-License-Identifier: MPL-2.0
// Annonce de mise à jour signée : seul l'auteur (clé privée hors du dépôt) peut annoncer une version ; le relais ne
// fait que transmettre. Vérifiée ici indépendamment avec node:crypto.
import assert from "node:assert/strict";
import { createPublicKey, verify as nodeVerify } from "node:crypto";
import { test } from "node:test";
import { announcementBytes, signAnnouncement, verifyAnnouncement } from "../src/announce.ts";
import { fromHex, hex } from "../src/bytes.ts";
import { signingKeyFromSeed } from "../src/crypto.ts";
import { versionBody } from "../src/relay.ts";

const SHA = "ab".repeat(32);
const seed = (n: number) => Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 0xff);

test("annonce : message signé = étiquette, version et empreinte, séparées par un octet nul", () => {
	assert.equal(new TextDecoder().decode(announcementBytes("0.2.0", SHA)), `wingpulse v1 annonce\u00000.2.0\u0000${SHA}`);
});

test("annonce : signature Ed25519 vérifiée aussi par node:crypto", async () => {
	const key = await signingKeyFromSeed(seed(1));
	const sig = await signAnnouncement(key, "0.2.0", SHA);
	assert.match(sig, /^[0-9a-f]{128}$/);
	const spki = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.pub]), format: "der", type: "spki" });
	assert.ok(nodeVerify(null, announcementBytes("0.2.0", SHA), spki, fromHex(sig)));
	assert.equal(await verifyAnnouncement(key.pub, "0.2.0", SHA, sig), true);
});

test("annonce : refusée si la version, l'empreinte, la signature ou la clé changent", async () => {
	const key = await signingKeyFromSeed(seed(1));
	const other = await signingKeyFromSeed(seed(2));
	const sig = await signAnnouncement(key, "0.2.0", SHA);
	assert.equal(await verifyAnnouncement(key.pub, "0.2.1", SHA, sig), false);
	assert.equal(await verifyAnnouncement(key.pub, "0.2.0", "cd".repeat(32), sig), false);
	assert.equal(await verifyAnnouncement(other.pub, "0.2.0", SHA, sig), false);
	const bent = fromHex(sig);
	bent[0]! ^= 1;
	assert.equal(await verifyAnnouncement(key.pub, "0.2.0", SHA, hex(bent)), false);
	for (const bad of ["", "zz", sig.slice(2), sig + "00"]) assert.equal(await verifyAnnouncement(key.pub, "0.2.0", SHA, bad), false, bad);
	assert.equal(await verifyAnnouncement(new Uint8Array(31), "0.2.0", SHA, sig), false);
});

test("relais : /v1/version seulement avec version, empreinte et signature bien formées", async () => {
	const key = await signingKeyFromSeed(seed(1));
	const sig = await signAnnouncement(key, "0.2.0", SHA);
	assert.equal(versionBody("0.2.0", SHA.toUpperCase(), sig.toUpperCase()), JSON.stringify({ version: "0.2.0", sha256: SHA, sig }));
	assert.equal(versionBody("0.2.0", SHA, undefined), null, "plus d'annonce sans signature");
	assert.equal(versionBody("0.2.0", undefined, sig), null);
	assert.equal(versionBody("0.2.0", SHA, "ab"), null);
	assert.equal(versionBody("v0.2", SHA, sig), null);
	assert.equal(versionBody(undefined, undefined, undefined), null);
});
