// SPDX-License-Identifier: MPL-2.0
// Le chef (spec §3 et §7) : création du groupe, admission, exclusion avec changement de clé.
// Rien n'est envoyé ici : chaque méthode rend les messages à émettre, dans l'ordre. Clés en mémoire seulement.

import { type Bytes, equal, hex } from "./bytes.ts";
import { type KeyPair, generateDhKey, generateSigningKey, randomBytes, x25519 } from "./crypto.ts";
import { Op, buildKeyWrap, buildOrder } from "./frame.ts";
import { type Invitation, encodeInvitation, roomKeys, wrapKey } from "./keys.ts";
import { Sequencer } from "./sequencer.ts";

export const INVITE_TTL_S = 2 * 3600;
/** Au-delà de 23 membres, les remises de clé sont étalées à 4 par seconde (spec §7). */
export const WRAPS_PER_SECOND = 4;
export const REWRAP_MIN_GAP_S = 10;

export interface Admitted {
	readonly pub: Bytes;
	readonly x: Bytes;
}

/** Messages à envoyer au relais ; `notBeforeS` : heure d'envoi au plus tôt (étalement des remises). */
export interface Outgoing {
	readonly bytes: Bytes;
	readonly notBeforeS: number;
}

export interface GroupParams {
	readonly host: string;
	readonly nowS: number;
	readonly maxMembers: number;
	readonly inviteTtlS?: number;
}

export class ChefSession {
	readonly ed: KeyPair;
	readonly x: KeyPair;
	readonly invitation: Invitation;
	readonly maxMembers: number;
	readonly #seq = new Sequencer();
	readonly #members = new Map<string, Admitted>();
	readonly #lastRewrap = new Map<string, number>();
	#epoch = 1;
	#kGrp: Bytes;

	private constructor(ed: KeyPair, x: KeyPair, invitation: Invitation, kGrp: Bytes, maxMembers: number) {
		this.ed = ed;
		this.x = x;
		this.invitation = invitation;
		this.#kGrp = kGrp;
		this.maxMembers = maxMembers;
	}

	/** Nouveau groupe : nouvelles clés, nouveau secret de lien, `k_grp` de l'époque 1 tirée au hasard. */
	static async create(p: GroupParams): Promise<ChefSession> {
		if (p.maxMembers < 1 || p.maxMembers > 24) throw new Error("max_members hors 1..24");
		const ed = await generateSigningKey();
		const x = await generateDhKey();
		const inv: Invitation = { host: p.host, s: randomBytes(16), chefEd: ed.pub, chefX: x.pub, expires: p.nowS + (p.inviteTtlS ?? INVITE_TTL_S) };
		encodeInvitation(inv); // refuse tout de suite un hôte invalide
		return new ChefSession(ed, x, inv, randomBytes(32), p.maxMembers);
	}

	get link(): string {
		return encodeInvitation(this.invitation);
	}

	/** Ce que le relais doit connaître à la création du salon. */
	async roomConfig(): Promise<{ roomId: Bytes; relayAuth: Bytes; chefEd: Bytes; expires: number; maxMembers: number }> {
		const rk = await roomKeys(this.invitation.s);
		return { ...rk, chefEd: this.ed.pub, expires: this.invitation.expires, maxMembers: this.maxMembers };
	}

	get epoch(): number {
		return this.#epoch;
	}

	/** Clé de groupe courante, pour chiffrer les trames du chef et lire celles des membres. */
	get groupKey(): Bytes {
		return this.#kGrp;
	}

	get members(): readonly Admitted[] {
		return [...this.#members.values()];
	}

	/** Prochain `seq` du chef, partagé par tous ses messages (spec §4 : tous types confondus). */
	nextSeq(): number {
		return this.#seq.next();
	}

	async #wrap(m: Admitted, tS: number): Promise<Bytes> {
		const shared = await x25519(this.x, m.x);
		if (!shared) throw new Error("clé X25519 du membre invalide");
		return buildKeyWrap({ signer: this.ed, seq: this.nextSeq(), t: tS }, this.#epoch, m.pub, await wrapKey(shared, m.pub, this.#epoch), this.#kGrp);
	}

	/** « Accepter » : ordre d'admission au relais, puis remise de la clé courante (spec §3). */
	async admit(m: Admitted, nowS: number): Promise<Outgoing[]> {
		if (equal(m.pub, this.ed.pub)) throw new Error("le chef est déjà dans le groupe");
		if (!this.#members.has(hex(m.pub)) && this.#members.size >= this.maxMembers) throw new Error("groupe plein");
		const order = await buildOrder({ signer: this.ed, seq: this.nextSeq(), t: nowS }, Op.Admit, m.pub);
		this.#members.set(hex(m.pub), { pub: Uint8Array.from(m.pub), x: Uint8Array.from(m.x) });
		return [{ bytes: order, notBeforeS: nowS }, { bytes: await this.#wrap(m, nowS), notBeforeS: nowS }];
	}

	/** « Refuser » une présentation : même ordre que l'exclusion (le relais bannit la clé), sans changement de clé. */
	async refuse(pub: Uint8Array, nowS: number): Promise<Outgoing[]> {
		if (this.#members.has(hex(pub))) throw new Error("déjà admis : utiliser exclude()");
		return [{ bytes: await buildOrder({ signer: this.ed, seq: this.nextSeq(), t: nowS }, Op.Exclude, pub), notBeforeS: nowS }];
	}

	/**
	 * « Exclure » (spec §7) : ordre au relais (coupure + bannissement), puis nouvelle `k_grp` tirée au hasard et remise
	 * aux seuls restants. L'ancienne clé est effacée tout de suite.
	 */
	async exclude(pub: Uint8Array, nowS: number): Promise<Outgoing[]> {
		if (equal(pub, this.ed.pub)) throw new Error("le chef ne peut pas s'exclure");
		const out: Outgoing[] = [{ bytes: await buildOrder({ signer: this.ed, seq: this.nextSeq(), t: nowS }, Op.Exclude, pub), notBeforeS: nowS }];
		this.#members.delete(hex(pub));
		this.#lastRewrap.delete(hex(pub));
		this.#kGrp.fill(0);
		this.#kGrp = randomBytes(32);
		this.#epoch++;
		const rest = [...this.#members.values()];
		for (let i = 0; i < rest.length; i++) {
			const at = rest.length > 23 ? nowS + Math.floor(i / WRAPS_PER_SECOND) : nowS;
			out.push({ bytes: await this.#wrap(rest[i]!, at), notBeforeS: at });
		}
		return out;
	}

	/**
	 * Un membre admis émet encore avec une époque dépassée (coupure pendant une exclusion) : on lui remet la clé
	 * courante, au plus une fois toutes les 10 s. Pas de message de demande : sa trame périmée suffit.
	 */
	async rewrapIfStale(pub: Uint8Array, theirEpoch: number, nowS: number): Promise<Outgoing[]> {
		const m = this.#members.get(hex(pub));
		if (!m || theirEpoch >= this.#epoch) return [];
		const last = this.#lastRewrap.get(hex(pub));
		if (last !== undefined && nowS - last < REWRAP_MIN_GAP_S) return [];
		this.#lastRewrap.set(hex(pub), nowS);
		return [{ bytes: await this.#wrap(m, nowS), notBeforeS: nowS }];
	}

	/** Fin du groupe : effacement des secrets en mémoire. */
	close(): void {
		this.#kGrp.fill(0);
		this.invitation.s.fill(0);
		this.#members.clear();
	}
}
