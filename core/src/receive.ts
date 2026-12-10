// SPDX-License-Identifier: MPL-2.0
// Réception côté client (spec §6) : membre (états et remises de clé) et chef (présentations).
// Les étapes sont faites dans l'ordre de la spec ; le numéro d'étape est rendu pour les tests et le débogage.

import { type Bytes, equal, hex, slice } from "./bytes.ts";
import { type KeyPair, aesGcmDecrypt, verify, x25519 } from "./crypto.ts";
import { type HelloContent, type StateContent, Kind, MSG_LEN, SIGNED_END, VERSION, decodeHello, decodeState, isKind, readHeader } from "./frame.ts";
import { fingerprint, helloKey, senderKey, wrapKey } from "./keys.ts";
import { Serial } from "./serial.ts";

export const MAX_SKEW_S = 15;

export type Step = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | "K" | "H";

export type Received =
	| { result: "ignore"; step: Step; reason: string }
	| { result: "non_conforme"; step: Step; reason: string; senderPub: Bytes }
	| { result: "accepte"; senderPub: Bytes; gap: boolean; content: StateContent }
	| { result: "cle_installee"; epoch: number };

const ignore = (step: Step, reason: string) => ({ result: "ignore", step, reason }) as const;

interface Checked {
	readonly kind: Kind;
	readonly epoch: number;
	readonly pub: Bytes;
	readonly seq: number;
}

/** Étapes 1 à 4, communes à tous les types. */
async function common(m: Uint8Array, nowS: number): Promise<Checked | { result: "ignore"; step: Step; reason: string }> {
	if (m.length !== MSG_LEN) return ignore(1, "taille");
	const h = readHeader(m);
	if (h.version !== VERSION || !isKind(h.kind)) return ignore(2, "version ou type inconnu");
	if (Math.abs(h.t - nowS) > MAX_SKEW_S) return ignore(3, "horodatage hors ±15 s");
	if (!(await verify(h.senderPub, m.subarray(SIGNED_END), m.subarray(0, SIGNED_END)))) return ignore(4, "signature");
	return { kind: h.kind, epoch: h.epoch, pub: h.senderPub, seq: h.seq };
}

/** Étape 5 : rejeu. `seq` est mémorisé dès qu'il est valide, même si la suite échoue. */
class SeqTable {
	readonly #last = new Map<string, number>();
	check(pub: Uint8Array, seq: number): { gap: boolean } | null {
		const k = hex(pub);
		const prev = this.#last.get(k);
		if (prev !== undefined && seq <= prev) return null;
		this.#last.set(k, seq);
		return { gap: prev !== undefined && seq > prev + 1 };
	}
}

export interface MemberOptions {
	/** Mes clés : Ed25519 (identité) et X25519 (réception de la clé de groupe). */
	readonly me: KeyPair;
	readonly meX: KeyPair;
	/** Lus dans le lien. */
	readonly chefEd: Uint8Array;
	readonly chefX: Uint8Array;
}

/** Client membre : reçoit les états et les remises de clé. Une seule clé de groupe à la fois, jamais sur disque. */
export class Member {
	readonly #o: MemberOptions;
	readonly #seq = new SeqTable();
	readonly #serial = new Serial();
	#key: Bytes | null = null;
	#epoch = 0;

	constructor(o: MemberOptions) {
		this.#o = o;
	}

	get epoch(): number {
		return this.#epoch;
	}

	/** Clé de groupe courante (pour chiffrer ses propres trames). */
	get groupKey(): Bytes | null {
		return this.#key;
	}

	/** Réservé au chef, qui tire lui-même la clé de chaque époque. L'ancienne est effacée tout de suite. */
	setGroupKey(epoch: number, key: Uint8Array): void {
		if (key.length !== 32 || epoch <= this.#epoch) throw new Error("clé ou époque invalide");
		this.#key?.fill(0);
		this.#key = Uint8Array.from(key);
		this.#epoch = epoch;
	}

	/** Messages traités un par un, dans l'ordre d'arrivée. */
	receive(m: Uint8Array, nowS: number): Promise<Received> {
		return this.#serial.run(() => this.#receive(m, nowS));
	}

	async #receive(m: Uint8Array, nowS: number): Promise<Received> {
		const c = await common(m, nowS);
		if ("result" in c) return c;
		if (c.kind === Kind.Order || c.kind === Kind.Hello) return ignore(2, "type non destiné à un membre");
		if (c.kind === Kind.KeyWrap && !equal(c.pub, this.#o.chefEd)) return ignore(4, "remise de clé non signée par le chef");
		const s = this.#seq.check(c.pub, c.seq);
		if (!s) return ignore(5, "rejeu (seq)");

		if (c.kind === Kind.KeyWrap) {
			if (!equal(m.subarray(44, 76), this.#o.me.pub)) return ignore("K", "remise destinée à un autre");
			if (c.epoch <= this.#epoch) return ignore("K", "époque déjà passée");
			const shared = await x25519(this.#o.meX, this.#o.chefX);
			const k = shared && (await aesGcmDecrypt(await wrapKey(shared, this.#o.me.pub, c.epoch), m.subarray(76, 88), m.subarray(0, 76), m.subarray(88, 136)));
			if (!k || k.length !== 32) return ignore("K", "déchiffrement (chef non conforme)");
			this.#key?.fill(0);
			this.#key = k; // l'ancienne clé est oubliée tout de suite : aucun délai de grâce
			this.#epoch = c.epoch;
			return { result: "cle_installee", epoch: c.epoch };
		}

		if (c.epoch !== this.#epoch || !this.#key) return ignore(6, "époque différente de la courante");
		const p = await aesGcmDecrypt(await senderKey(this.#key, c.pub), m.subarray(44, 56), m.subarray(0, 44), m.subarray(56, 136));
		if (!p) return { result: "non_conforme", step: 7, reason: "déchiffrement", senderPub: c.pub };
		const d = decodeState(p, equal(c.pub, this.#o.chefEd));
		if (!d.ok) return { result: "non_conforme", step: 8, reason: d.reason, senderPub: c.pub };
		return { result: "accepte", senderPub: c.pub, gap: s.gap, content: d.value };
	}
}

export type HelloReceived =
	| { result: "ignore"; step: Step; reason: string }
	| { result: "non_conforme"; step: "H"; reason: string; senderPub: Bytes; fingerprint: string }
	| { result: "accepte"; senderPub: Bytes; memberX: Bytes; fingerprint: string; content: HelloContent };

/** Boîte du chef : présentations des membres en attente (spec §6, étape H). */
export class ChefInbox {
	readonly #chefX: KeyPair;
	readonly #seq = new SeqTable();
	readonly #serial = new Serial();

	constructor(chefX: KeyPair) {
		this.#chefX = chefX;
	}

	receive(m: Uint8Array, nowS: number): Promise<HelloReceived> {
		return this.#serial.run(() => this.#receive(m, nowS));
	}

	async #receive(m: Uint8Array, nowS: number): Promise<HelloReceived> {
		const c = await common(m, nowS);
		if ("result" in c) return c;
		if (c.kind !== Kind.Hello) return ignore(2, "pas une présentation");
		if (!this.#seq.check(c.pub, c.seq)) return ignore(5, "rejeu (seq)");
		const fp = await fingerprint(c.pub);
		const memberX = slice(m, 44, 76);
		const nc = (reason: string): HelloReceived => ({ result: "non_conforme", step: "H", reason, senderPub: c.pub, fingerprint: fp });
		const shared = await x25519(this.#chefX, memberX);
		const p = shared && (await aesGcmDecrypt(await helloKey(shared, c.pub), m.subarray(76, 88), m.subarray(0, 88), m.subarray(88, 136)));
		if (!p) return nc("déchiffrement");
		const d = decodeHello(p);
		if (!d.ok) return nc(d.reason);
		return { result: "accepte", senderPub: c.pub, memberX, fingerprint: fp, content: d.value };
	}
}
