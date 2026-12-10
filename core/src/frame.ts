// SPDX-License-Identifier: MPL-2.0
// Messages de 200 octets (spec §4) et contenu de l'état (spec §5). Liste blanche fermée : tout octet hors
// énumération, ou un bourrage non nul, fait rejeter le contenu.

import { type Bytes, concat, isZero, readU16, readU32, slice, u16, u32 } from "./bytes.ts";
import { type KeyPair, aesGcmEncrypt, randomBytes, sign } from "./crypto.ts";

export const MSG_LEN = 200;
export const SIGNED_END = 136;
export const VERSION = 1;
export const STATE_LEN = 64;
export const HELLO_LEN = 32;

export const Kind = { State: 1, Order: 2, KeyWrap: 3, Hello: 4 } as const;
export type Kind = (typeof Kind)[keyof typeof Kind];
export const isKind = (k: number): k is Kind => k >= 1 && k <= 4;

export const Op = { Admit: 1, Exclude: 2 } as const;
export type Op = (typeof Op)[keyof typeof Op];

export const ROLE_COUNT = 12;
export const NICK_MAX = 16;
export const NICK = /^[A-Za-z0-9_-]{1,16}$/;
export const BACKUP_TTL_MIN = 1;
export const BACKUP_TTL_MAX = 60;
export const BACKUP_TTL_DEFAULT = 10;
/** Escouades (brouillon 5) : 6 au plus, chacune un type + un nom court facultatif, même alphabet que les pseudos. */
export const GROUP_KINDS = ["group", "raid", "squadron"] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];
export const SQUAD_MAX = 6;
export const GROUP_NAME_MAX = 12;
export const GROUP_NAME = /^[A-Za-z0-9_-]{0,12}$/;
/** Nom de l'orga (brouillon 5) : choisi à la création, 1 à 12 caractères. */
export const ORG_NAME = /^[A-Za-z0-9_-]{1,12}$/;

// ---------- en-tête ----------

export interface Header {
	readonly version: number;
	readonly kind: number;
	readonly epoch: number;
	readonly senderPub: Bytes;
	readonly seq: number;
	readonly t: number;
}

export function readHeader(m: Uint8Array): Header {
	return { version: m[0]!, kind: m[1]!, epoch: readU16(m, 2), senderPub: slice(m, 4, 36), seq: readU32(m, 36), t: readU32(m, 40) };
}

const header = (kind: Kind, epoch: number, pub: Uint8Array, seq: number, t: number): Bytes =>
	concat([Uint8Array.of(VERSION, kind), u16(epoch), pub, u32(seq), u32(t)]);

async function finish(signer: KeyPair, head: Uint8Array, body: Uint8Array): Promise<Bytes> {
	const signed = concat([head, body]);
	if (signed.length !== SIGNED_END) throw new Error(`corps de taille ${signed.length}`);
	return concat([signed, await sign(signer, signed)]);
}

// ---------- contenu de l'état (kind 1) ----------

export type Locomotion = "seated" | "on_foot" | "eva" | "downed";
export const LOCOMOTION: readonly Locomotion[] = ["seated", "on_foot", "eva", "downed"];

/**
 * « J'y vais » / « J'arrive » : la demande `req` de l'allié `target` (member_id, 8 octets). `done` (brouillon 4) :
 * « Je suis là » / « Soigné », la demande est close pour tout le groupe.
 */
export interface Ack {
	readonly target: Bytes;
	readonly req: number;
	readonly done?: boolean;
}

/** Nom d'une escouade. `name` peut être vide (type seul). */
export interface GroupLabel {
	readonly kind: GroupKind;
	readonly name: string;
}

/**
 * Annonce du chef (brouillon 5, octets 49 à 63, trames du chef seulement), une par trame, à tour de rôle : nom de
 * l'orga, nom d'une escouade (`label` = `null` : escouade supprimée), ou rangement d'un membre (`target` = member_id).
 */
export type Announce =
	| { readonly type: "org"; readonly name: string }
	| { readonly type: "squad"; readonly index: number; readonly label: GroupLabel | null }
	| { readonly type: "assign"; readonly squad: number; readonly target: Bytes };

export interface StateContent {
	/** 0 = au sol (avec `locomotion = downed`) ou mort, 1 à 5 = paliers, `null` = non partagé. */
	readonly health: number | null;
	/** `null` = non partagé (pause, inconnu). */
	readonly locomotion: Locomotion | null;
	readonly paused: boolean;
	/** 0 à 11, `null` = non déclaré. */
	readonly role: number | null;
	readonly overlayOk: boolean;
	/** Numéro de la demande de médecin en cours, 0 si aucune. */
	readonly medicReq: number;
	/** Numéro de la demande de renfort en cours, 0 si aucune. */
	readonly backupReq: number;
	readonly ackMedic: Ack | null;
	readonly ackBackup: Ack | null;
	readonly nick: string;
	/** Durée de vie d'une demande de renfort, en minutes : 1 à 60 dans les trames du chef, 0 sinon. */
	readonly backupTtlMin: number;
	/** Escouade de l'émetteur : 0 = aucune, 1 à 6 (rangé par le chef). Absent = 0. */
	readonly squad?: number;
	/** Annonce : trames du chef seulement (`null` ou absent sinon). */
	readonly announce?: Announce | null;
}

const NONE = 0xff;

export function encodeState(c: StateContent): Bytes {
	const err = checkContent(c);
	if (err) throw new Error(err);
	const p = new Uint8Array(STATE_LEN);
	p[0] = c.health ?? NONE;
	p[1] = c.squad ?? 0;
	p[2] = c.locomotion === null ? NONE : LOCOMOTION.indexOf(c.locomotion);
	p[4] = c.paused ? 1 : 0;
	p[5] = c.role ?? NONE;
	p[6] = (c.medicReq ? 1 : 0) | (c.backupReq ? 2 : 0) | (c.overlayOk ? 4 : 0) | (c.ackMedic?.done ? 8 : 0) | (c.ackBackup?.done ? 16 : 0);
	p[7] = c.backupTtlMin;
	p.set(u16(c.medicReq), 8);
	p.set(u16(c.backupReq), 10);
	if (c.ackMedic) {
		p.set(c.ackMedic.target, 12);
		p.set(u16(c.ackMedic.req), 20);
	}
	if (c.ackBackup) {
		p.set(c.ackBackup.target, 22);
		p.set(u16(c.ackBackup.req), 30);
	}
	p[32] = c.nick.length;
	for (let i = 0; i < c.nick.length; i++) p[33 + i] = c.nick.charCodeAt(i);
	const a = c.announce;
	const put = (o: number, name: string) => {
		p[o] = name.length;
		for (let i = 0; i < name.length; i++) p[o + 1 + i] = name.charCodeAt(i);
	};
	if (a?.type === "org") {
		p[49] = 1;
		put(50, a.name);
	} else if (a?.type === "squad") {
		p[49] = 2;
		p[50] = a.index | ((a.label ? GROUP_KINDS.indexOf(a.label.kind) + 1 : 0) << 4);
		put(51, a.label?.name ?? "");
	} else if (a?.type === "assign") {
		p[49] = 3;
		p[50] = a.squad;
		p.set(a.target, 51);
	}
	return p;
}

/** Ce qu'un émetteur ne doit jamais produire (contrôle avant envoi). */
function checkContent(c: StateContent): string | null {
	if (c.health !== null && !(Number.isInteger(c.health) && c.health >= 0 && c.health <= 5)) return "santé hors paliers";
	if (c.role !== null && !(Number.isInteger(c.role) && c.role >= 0 && c.role < ROLE_COUNT)) return "rôle hors énumération";
	if (c.locomotion === "downed" && !(c.health === null || c.health === 0)) return "au sol avec une santé non nulle";
	if (c.paused && (!(c.locomotion === null || c.locomotion === "downed") || !(c.health === null || c.health === 0))) return "pause avec des vitaux partagés";
	for (const n of [c.medicReq, c.backupReq]) if (!(Number.isInteger(n) && n >= 0 && n <= 0xffff)) return "numéro de demande invalide";
	for (const a of [c.ackMedic, c.ackBackup]) if (a && (a.target.length !== 8 || isZero(a.target) || !(a.req >= 1 && a.req <= 0xffff))) return "réponse invalide";
	if (!NICK.test(c.nick)) return "pseudo invalide";
	if (!(c.backupTtlMin === 0 || (c.backupTtlMin >= BACKUP_TTL_MIN && c.backupTtlMin <= BACKUP_TTL_MAX))) return "rf_ttl invalide";
	const sq = c.squad ?? 0;
	if (!(Number.isInteger(sq) && sq >= 0 && sq <= SQUAD_MAX)) return "escouade hors bornes";
	const a = c.announce;
	if (a) {
		if (c.backupTtlMin === 0) return "annonce hors des trames du chef";
		const okIndex = (n: number, min: number) => Number.isInteger(n) && n >= min && n <= SQUAD_MAX;
		if (a.type === "org" && !ORG_NAME.test(a.name)) return "nom d'orga invalide";
		if (a.type === "squad" && (!okIndex(a.index, 1) || (a.label && (!GROUP_KINDS.includes(a.label.kind) || !GROUP_NAME.test(a.label.name))))) return "escouade invalide";
		if (a.type === "assign" && (!okIndex(a.squad, 0) || a.target.length !== 8 || isZero(a.target))) return "rangement invalide";
	}
	return null;
}

const inEnum = (v: number, max: number, extra: readonly number[] = []): boolean => v <= max || extra.includes(v);

export function checkNick(len: number, bytes: Uint8Array): string | null {
	if (len < 1 || len > NICK_MAX) return "nick_len hors bornes";
	if (!NICK.test(String.fromCharCode(...bytes.subarray(0, len)))) return "pseudo hors alphabet";
	if (!isZero(bytes.subarray(len, NICK_MAX))) return "octets après le pseudo non nuls";
	return null;
}

export type Decoded<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Étape 8 de la réception (spec §6). `fromChef` : l'émetteur est `chef_ed`. */
export function decodeState(p: Uint8Array, fromChef: boolean): Decoded<StateContent> {
	const bad = (reason: string): Decoded<StateContent> => ({ ok: false, reason });
	if (p.length !== STATE_LEN) return bad("taille du contenu");
	if (!inEnum(p[0]!, 5, [NONE])) return bad("health hors énumération");
	if (p[1]! > SQUAD_MAX) return bad("squad hors bornes");
	if (!inEnum(p[2]!, 3, [NONE])) return bad("locomotion hors énumération");
	if (p[3] !== 0) return bad("octet réservé 3 non nul");
	if (p[4]! > 1) return bad("presence hors énumération");
	if (p[2] === 3 && !(p[0] === 0 || p[0] === NONE)) return bad("au sol avec une santé non nulle");
	if (p[4] === 1 && (!(p[0] === 0 || p[0] === NONE) || !(p[2] === 3 || p[2] === NONE))) return bad("pause avec des vitaux partagés");
	if (!inEnum(p[5]!, ROLE_COUNT - 1, [NONE])) return bad("role hors énumération");
	if (p[6]! & 0xe0) return bad("flags : bit réservé à 1");
	if (fromChef ? p[7]! < BACKUP_TTL_MIN || p[7]! > BACKUP_TTL_MAX : p[7] !== 0) return bad("rf_ttl invalide");
	const medicReq = readU16(p, 8);
	const backupReq = readU16(p, 10);
	if (!!(p[6]! & 1) !== (medicReq !== 0)) return bad("bit0 et med_req_id incohérents");
	if (!!(p[6]! & 2) !== (backupReq !== 0)) return bad("bit1 et rf_req_id incohérents");
	for (const o of [12, 22]) if (isZero(p.subarray(o, o + 8)) !== (readU16(p, o + 8) === 0)) return bad("réponse incohérente (cible et numéro)");
	if (p[6]! & 8 && isZero(p.subarray(12, 20))) return bad("bit3 (soigné) sans réponse au médecin");
	if (p[6]! & 16 && isZero(p.subarray(22, 30))) return bad("bit4 (je suis là) sans réponse au renfort");
	const n = checkNick(p[32]!, p.subarray(33, 49));
	if (n) return bad(n);
	const g = fromChef ? checkAnnounce(p) : isZero(p.subarray(49, 64)) ? null : "annonce hors des trames du chef";
	if (g) return bad(g);
	const ack = (o: number, bit: number): Ack | null => (isZero(p.subarray(o, o + 8)) ? null : { target: slice(p, o, o + 8), req: readU16(p, o + 8), done: !!(p[6]! & bit) });
	return {
		ok: true,
		value: {
			health: p[0] === NONE ? null : p[0]!,
			locomotion: p[2] === NONE ? null : LOCOMOTION[p[2]!]!,
			paused: p[4] === 1,
			role: p[5] === NONE ? null : p[5]!,
			overlayOk: !!(p[6]! & 4),
			medicReq,
			backupReq,
			ackMedic: ack(12, 8),
			ackBackup: ack(22, 16),
			nick: String.fromCharCode(...p.subarray(33, 33 + p[32]!)),
			backupTtlMin: p[7]!,
			squad: p[1]!,
			announce: readAnnounce(p),
		},
	};
}

/** Octets 49 à 63 d'une trame du chef (brouillon 5) : `ann_type` puis l'annonce, bourrage à 0. */
function checkAnnounce(p: Uint8Array): string | null {
	const name = (o: number, min: number): string | null => {
		const len = p[o]!;
		if (len < min || len > GROUP_NAME_MAX) return "longueur de nom hors bornes";
		if (!GROUP_NAME.test(String.fromCharCode(...p.subarray(o + 1, o + 1 + len)))) return "nom hors alphabet";
		return isZero(p.subarray(o + 1 + len, 64)) ? null : "octets après le nom non nuls";
	};
	switch (p[49]) {
		case 0:
			return isZero(p.subarray(50, 64)) ? null : "annonce vide non nulle";
		case 1:
			return name(50, 1);
		case 2: {
			const index = p[50]! & 0x0f, kind = p[50]! >> 4;
			if (index < 1 || index > SQUAD_MAX) return "numéro d'escouade hors bornes";
			if (kind > GROUP_KINDS.length) return "type d'escouade hors énumération";
			if (kind === 0 && p[51] !== 0) return "escouade supprimée avec un nom";
			return name(51, 0);
		}
		case 3:
			if (p[50]! > SQUAD_MAX) return "rangement : escouade hors bornes";
			if (isZero(p.subarray(51, 59))) return "rangement sans membre";
			return isZero(p.subarray(59, 64)) ? null : "octets après le rangement non nuls";
		default:
			return "ann_type hors énumération";
	}
}

function readAnnounce(p: Uint8Array): Announce | null {
	const str = (o: number) => String.fromCharCode(...p.subarray(o + 1, o + 1 + p[o]!));
	if (p[49] === 1) return { type: "org", name: str(50) };
	if (p[49] === 2) {
		const kind = p[50]! >> 4;
		return { type: "squad", index: p[50]! & 0x0f, label: kind ? { kind: GROUP_KINDS[kind - 1]!, name: str(51) } : null };
	}
	if (p[49] === 3) return { type: "assign", squad: p[50]!, target: slice(p, 51, 59) };
	return null;
}

// ---------- présentation (kind 4), contenu ----------

export interface HelloContent {
	readonly nick: string;
	readonly role: number | null;
}

export function encodeHello(h: HelloContent): Bytes {
	if (!NICK.test(h.nick)) throw new Error("pseudo invalide");
	if (h.role !== null && !(Number.isInteger(h.role) && h.role >= 0 && h.role < ROLE_COUNT)) throw new Error("rôle hors énumération");
	const p = new Uint8Array(HELLO_LEN);
	p[0] = h.nick.length;
	for (let i = 0; i < h.nick.length; i++) p[1 + i] = h.nick.charCodeAt(i);
	p[17] = h.role ?? NONE;
	return p;
}

export function decodeHello(p: Uint8Array): Decoded<HelloContent> {
	if (p.length !== HELLO_LEN) return { ok: false, reason: "taille du contenu" };
	const n = checkNick(p[0]!, p.subarray(1, 17));
	if (n) return { ok: false, reason: n };
	if (!inEnum(p[17]!, ROLE_COUNT - 1, [NONE])) return { ok: false, reason: "role hors énumération" };
	if (!isZero(p.subarray(18, 32))) return { ok: false, reason: "bourrage non nul" };
	return { ok: true, value: { nick: String.fromCharCode(...p.subarray(1, 1 + p[0]!)), role: p[17] === NONE ? null : p[17]! } };
}

// ---------- construction des messages ----------

export interface Envelope {
	readonly signer: KeyPair;
	readonly seq: number;
	readonly t: number;
	/** Nonce imposé : tests et vecteurs seulement. Sinon tiré au hasard. */
	readonly nonce?: Uint8Array;
}

/** Trame d'état chiffrée avec `k_s` (spec §4, kind 1). */
export async function buildState(env: Envelope, epoch: number, senderKey: Uint8Array, content: StateContent): Promise<Bytes> {
	if (epoch < 1) throw new Error("époque invalide");
	const head = header(Kind.State, epoch, env.signer.pub, env.seq, env.t);
	const nonce = env.nonce ?? randomBytes(12);
	return finish(env.signer, head, concat([nonce, await aesGcmEncrypt(senderKey, nonce, head, encodeState(content))]));
}

/** Ordre au relais, en clair (spec §4, kind 2). */
export function buildOrder(env: Envelope, op: Op, targetPub: Uint8Array): Promise<Bytes> {
	return finish(env.signer, header(Kind.Order, 0, env.signer.pub, env.seq, env.t), concat([Uint8Array.of(op), targetPub, new Uint8Array(59)]));
}

/** Remise de la clé de groupe `epoch` à `targetPub` (spec §4, kind 3). `wrapKey` = `k_wrap`. */
export async function buildKeyWrap(env: Envelope, epoch: number, targetPub: Uint8Array, wrapKey: Uint8Array, kGrp: Uint8Array): Promise<Bytes> {
	if (epoch < 1) throw new Error("époque invalide");
	const head = header(Kind.KeyWrap, epoch, env.signer.pub, env.seq, env.t);
	const nonce = env.nonce ?? randomBytes(12);
	return finish(env.signer, head, concat([targetPub, nonce, await aesGcmEncrypt(wrapKey, nonce, concat([head, targetPub]), kGrp)]));
}

/** Présentation au chef (spec §4, kind 4). `helloKey` = `k_hello`. */
export async function buildHello(env: Envelope, memberX: Uint8Array, helloKey: Uint8Array, content: HelloContent): Promise<Bytes> {
	const head = header(Kind.Hello, 0, env.signer.pub, env.seq, env.t);
	const nonce = env.nonce ?? randomBytes(12);
	return finish(env.signer, head, concat([memberX, nonce, await aesGcmEncrypt(helloKey, nonce, concat([head, memberX, nonce]), encodeHello(content))]));
}
