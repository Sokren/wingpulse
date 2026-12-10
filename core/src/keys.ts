// SPDX-License-Identifier: MPL-2.0
// Dérivations de clés (spec §2) et lien d'invitation (spec §3).
// Étiquettes figées avec le nom définitif, WingPulse (spec §10, point 6) : les changer change le protocole et les vecteurs.

import { type Bytes, base32, concat, fromBase32, hex, readU32, slice, u16, u32, utf8 } from "./bytes.ts";
import { hkdf, hmacSha256, sha256 } from "./crypto.ts";

export const LABEL = {
	room: "wingpulse v1 room",
	relay: "wingpulse v1 relay",
	sender: "wingpulse v1 sender",
	wrap: "wingpulse v1 wrap",
	hello: "wingpulse v1 hello",
	join: "wingpulse v1 join",
	joinSig: "wingpulse v1 joinsig",
	code: "wingpulse v1 code",
} as const;

export const LINK_SCHEME = "wingpulse://";

/** Ce que le lien donne : l'accès à la salle d'attente, rien d'autre. */
export interface RoomKeys {
	readonly roomId: Bytes; // 16
	readonly relayAuth: Bytes; // 32
}

export async function roomKeys(s: Uint8Array): Promise<RoomKeys> {
	if (s.length !== 16) throw new Error("secret de lien de 16 octets attendu");
	return { roomId: await hkdf(s, utf8(LABEL.room), 16), relayAuth: await hkdf(s, utf8(LABEL.relay), 32) };
}

/** `k_s` : clé de chiffrement de l'état d'un émetteur pour une époque. */
export const senderKey = (kGrp: Uint8Array, senderPub: Uint8Array): Promise<Bytes> =>
	hkdf(kGrp, concat([utf8(LABEL.sender), senderPub]), 32);

/** `k_wrap` : remise de la clé de groupe `epoch` à `targetPub`. */
export const wrapKey = (shared: Uint8Array, targetPub: Uint8Array, epoch: number): Promise<Bytes> =>
	hkdf(shared, concat([utf8(LABEL.wrap), targetPub, u16(epoch)]), 32);

/** `k_hello` : présentation d'un membre en attente au chef. */
export const helloKey = (shared: Uint8Array, senderPub: Uint8Array): Promise<Bytes> =>
	hkdf(shared, concat([utf8(LABEL.hello), senderPub]), 32);

/** Preuve de jonction envoyée au relais dans `Sec-WebSocket-Protocol`. */
export const joinProof = (relayAuth: Uint8Array, roomId: Uint8Array, senderPub: Uint8Array, t: number): Promise<Bytes> =>
	hmacSha256(relayAuth, concat([utf8(LABEL.join), roomId, senderPub, u32(t)]));

/**
 * Signature de jonction (Ed25519 par la clé du membre) : seul le détenteur de la clé privée peut prendre sa place au
 * relais. La preuve HMAC seule ne suffit pas : tout porteur du lien connaît `relayAuth` (brouillon 6, point 1).
 */
export const joinSigData = (roomId: Uint8Array, senderPub: Uint8Array, t: number): Bytes =>
	concat([utf8(LABEL.joinSig), roomId, senderPub, u32(t)]);

/**
 * Code du groupe (spec §2) : 16 chiffres en 4 blocs, calculés sur chaque PC depuis la clé de groupe de l'époque.
 * Les membres le comparent de vive voix : même code = même clé, personne entre eux. Il ne révèle rien de la clé.
 */
export async function groupCode(kGrp: Uint8Array, epoch: number): Promise<string> {
	const d = await hkdf(kGrp, concat([utf8(LABEL.code), u16(epoch)]), 8);
	let n = 0n;
	for (const b of d) n = (n << 8n) | BigInt(b);
	return (n % 10n ** 16n).toString().padStart(16, "0").replace(/(\d{4})(?=\d)/g, "$1 ");
}

/** `member_id` = SHA-256(pub)[0..8]. */
export const memberId = async (pub: Uint8Array): Promise<Bytes> => slice(await sha256(pub), 0, 8);

/** Empreinte affichée : 4 premiers caractères hexa de `member_id`, en majuscules (« 7F3A »). */
export const fingerprint = async (pub: Uint8Array): Promise<string> => hex(await memberId(pub)).slice(0, 4).toUpperCase();

// ---------- lien d'invitation ----------

export interface Invitation {
	readonly host: string;
	readonly s: Bytes; // 16
	readonly chefEd: Bytes; // 32
	readonly chefX: Bytes; // 32
	readonly expires: number; // secondes Unix
}

const HOST = /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/;

export function encodeInvitation(inv: Invitation): string {
	if (!HOST.test(inv.host)) throw new Error("hôte invalide");
	return `${LINK_SCHEME}${inv.host}/#${base32(concat([inv.s, inv.chefEd, inv.chefX, u32(inv.expires)]))}`;
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$/;

/**
 * Adresse du salon. Toujours `wss://` (WebSocket dans TLS, comme HTTPS) : la jonction, l'IP et les horaires ne
 * circulent jamais en clair. Le clair (`ws://`) n'est possible que vers la machine elle-même (tests, relais local
 * derrière un VPN), et seulement si l'appelant le demande.
 */
export function relayUrl(host: string, roomId: Uint8Array, o: { allowLoopbackPlaintext?: boolean } = {}): string {
	const loopback = LOOPBACK.test(host);
	if (!HOST.test(host) && !loopback) throw new Error("hôte invalide");
	const scheme = loopback && o.allowLoopbackPlaintext ? "ws" : "wss";
	return `${scheme}://${host}/v1/${hex(roomId)}`;
}

/** Lecture stricte : la moindre irrégularité fait refuser le lien. */
export function decodeInvitation(link: string): Invitation {
	if (!link.startsWith(LINK_SCHEME)) throw new Error("schéma inconnu");
	const rest = link.slice(LINK_SCHEME.length);
	const i = rest.indexOf("/#");
	if (i < 0) throw new Error("lien incomplet");
	const host = rest.slice(0, i);
	if (!HOST.test(host)) throw new Error("hôte invalide");
	const raw = fromBase32(rest.slice(i + 2));
	if (raw.length !== 84) throw new Error("lien de mauvaise taille");
	return { host, s: slice(raw, 0, 16), chefEd: slice(raw, 16, 48), chefX: slice(raw, 48, 80), expires: readU32(raw, 80) };
}
