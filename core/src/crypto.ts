// SPDX-License-Identifier: MPL-2.0
// Cryptographie par WebCrypto (globalThis.crypto.subtle), identique dans Node ≥ 24, les Workers et le navigateur.
// Aucune bibliothèque. Les clés privées restent des CryptoKey non extractibles, en mémoire seulement (spec §2).

import { type Bytes, concat, fromHex } from "./bytes.ts";

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const buf = (b: Uint8Array): Bytes => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? (b as Bytes) : b.slice());

export const randomBytes = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n));

export async function sha256(data: Uint8Array): Promise<Bytes> {
	return new Uint8Array(await subtle().digest("SHA-256", buf(data)));
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
	const k = await subtle().importKey("raw", buf(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return new Uint8Array(await subtle().sign("HMAC", k, buf(data)));
}

/** HKDF-SHA256, sel vide (spec §2). */
export async function hkdf(ikm: Uint8Array, info: Uint8Array, length: number): Promise<Bytes> {
	const k = await subtle().importKey("raw", buf(ikm), "HKDF", false, ["deriveBits"]);
	const bits = await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: buf(info) }, k, length * 8);
	return new Uint8Array(bits);
}

// ---------- AES-256-GCM ----------

export async function aesGcmEncrypt(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Bytes> {
	const k = await subtle().importKey("raw", buf(key), "AES-GCM", false, ["encrypt"]);
	return new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: buf(nonce), additionalData: buf(aad), tagLength: 128 }, k, buf(plaintext)));
}

/** `null` si l'authentification échoue (mauvaise clé, octet modifié). */
export async function aesGcmDecrypt(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, ciphertextAndTag: Uint8Array): Promise<Bytes | null> {
	try {
		const k = await subtle().importKey("raw", buf(key), "AES-GCM", false, ["decrypt"]);
		return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: buf(nonce), additionalData: buf(aad), tagLength: 128 }, k, buf(ciphertextAndTag)));
	} catch {
		return null;
	}
}

// ---------- paires de clés ----------

/** Paire de clés : privée non extractible, publique en 32 octets bruts. */
export interface KeyPair {
	readonly priv: CryptoKey;
	readonly pub: Bytes;
}

const PKCS8 = {
	Ed25519: fromHex("302e020100300506032b657004220420"),
	X25519: fromHex("302e020100300506032b656e04220420"),
} as const;

function fromBase64Url(s: string): Bytes {
	const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
	return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

async function generate(alg: "Ed25519" | "X25519"): Promise<KeyPair> {
	const usages: KeyUsage[] = alg === "Ed25519" ? ["sign", "verify"] : ["deriveBits"];
	const p = (await subtle().generateKey({ name: alg }, false, usages)) as CryptoKeyPair;
	return { priv: p.privateKey, pub: new Uint8Array(await subtle().exportKey("raw", p.publicKey)) };
}

/**
 * Paire tirée d'une graine de 32 octets. Réservé aux tests et aux vecteurs : en usage normal, les clés sont générées
 * (`generateSigningKey`, `generateDhKey`) et ne quittent jamais la mémoire.
 */
async function fromSeed(alg: "Ed25519" | "X25519", seed: Uint8Array): Promise<KeyPair> {
	if (seed.length !== 32) throw new Error("graine de 32 octets attendue");
	const der = concat([PKCS8[alg], seed]);
	const usages: KeyUsage[] = alg === "Ed25519" ? ["sign"] : ["deriveBits"];
	// Extractible le temps de lire la clé publique (champ `x` du JWK), puis réimportée non extractible.
	const tmp = await subtle().importKey("pkcs8", der, { name: alg }, true, usages);
	const jwk = await subtle().exportKey("jwk", tmp);
	if (!jwk.x) throw new Error("clé publique absente");
	const priv = await subtle().importKey("pkcs8", der, { name: alg }, false, usages);
	return { priv, pub: fromBase64Url(jwk.x) };
}

export const generateSigningKey = (): Promise<KeyPair> => generate("Ed25519");
export const generateDhKey = (): Promise<KeyPair> => generate("X25519");
export const signingKeyFromSeed = (seed: Uint8Array): Promise<KeyPair> => fromSeed("Ed25519", seed);
export const dhKeyFromSeed = (seed: Uint8Array): Promise<KeyPair> => fromSeed("X25519", seed);

// ---------- Ed25519 ----------

export async function sign(key: KeyPair, data: Uint8Array): Promise<Bytes> {
	return new Uint8Array(await subtle().sign("Ed25519", key.priv, buf(data)));
}

/** `false` aussi pour une clé publique invalide : jamais d'exception sur une entrée reçue. */
export async function verify(pub: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
	try {
		const k = await subtle().importKey("raw", buf(pub), { name: "Ed25519" }, false, ["verify"]);
		return await subtle().verify("Ed25519", k, buf(signature), buf(data));
	} catch {
		return false;
	}
}

// ---------- X25519 ----------

/** Secret partagé de 32 octets, ou `null` si la clé publique reçue est invalide (point de petit ordre…). */
export async function x25519(priv: KeyPair, peerPub: Uint8Array): Promise<Bytes | null> {
	try {
		const k = await subtle().importKey("raw", buf(peerPub), { name: "X25519" }, false, []);
		return new Uint8Array(await subtle().deriveBits({ name: "X25519", public: k }, priv.priv, 256));
	} catch {
		return null;
	}
}
