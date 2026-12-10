// SPDX-License-Identifier: MPL-2.0
// Annonce de mise à jour signée. L'auteur signe « version + empreinte du zip » avec sa clé Ed25519 (privée, jamais dans
// le dépôt) ; le relais de l'org ne fait que transmettre la signature sur `GET /v1/version` ; le plugin la vérifie avec
// la clé publique de l'auteur, écrite en dur. Un relais malveillant ne peut donc qu'annoncer rien, ou une version
// ancienne déjà signée (le plugin ignore toute version égale ou inférieure à la sienne).

import { type Bytes, concat, fromHex, hex, utf8 } from "./bytes.ts";
import { type KeyPair, sign, verify } from "./crypto.ts";

export const ANNOUNCE_LABEL = "wingpulse v1 annonce";
export const ANNOUNCE_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
export const ANNOUNCE_SHA256 = /^[0-9a-f]{64}$/;
export const ANNOUNCE_SIG = /^[0-9a-f]{128}$/;

/** Octets signés : étiquette, 0x00, version, 0x00, empreinte en hexa minuscule. */
export function announcementBytes(version: string, sha256: string): Bytes {
	return concat([utf8(ANNOUNCE_LABEL), new Uint8Array([0]), utf8(version), new Uint8Array([0]), utf8(sha256)]);
}

/** Signature en hexa (128 caractères). Réservé à l'outil de l'auteur (`tools/annonce.mjs`) et aux tests. */
export async function signAnnouncement(key: KeyPair, version: string, sha256: string): Promise<string> {
	return hex(await sign(key, announcementBytes(version, sha256.toLowerCase())));
}

/** `true` seulement pour une signature valide de cette clé ; `false` pour toute entrée mal formée (jamais d'exception). */
export async function verifyAnnouncement(pub: Uint8Array, version: string, sha256: string, sig: string): Promise<boolean> {
	if (pub.length !== 32 || !ANNOUNCE_VERSION.test(version) || !ANNOUNCE_SHA256.test(sha256) || !ANNOUNCE_SIG.test(sig)) return false;
	return verify(pub, fromHex(sig), announcementBytes(version, sha256));
}
