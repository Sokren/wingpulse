// SPDX-License-Identifier: MPL-2.0
// Le membre (spec §3 à §5) : jonction, présentation, réception, émission de son état.
// Rien n'est envoyé ici : les méthodes rendent les octets à émettre. Clés neuves à chaque lancement, en mémoire.

import type { Bytes } from "./bytes.ts";
import { type KeyPair, generateDhKey, generateSigningKey, sign, x25519 } from "./crypto.ts";
import { type HelloContent, type StateContent, buildHello, buildState } from "./frame.ts";
import { type Invitation, decodeInvitation, groupCode, helloKey, joinProof, joinSigData, roomKeys, senderKey } from "./keys.ts";
import { Member, type Received } from "./receive.ts";
import { Sequencer } from "./sequencer.ts";
import type { ChefSession } from "./chef.ts";

export interface JoinParams {
	readonly roomId: Bytes;
	readonly pub: Bytes;
	readonly t: number;
	readonly proof: Bytes;
	/** Signature de jonction par la clé du membre (spec §3). */
	readonly sig: Bytes;
}

export class MemberSession {
	readonly ed: KeyPair;
	readonly x: KeyPair;
	readonly invitation: Invitation;
	readonly #receiver: Member;
	/** `seq` partagé par tous les messages de cette clé (spec §4) : celui du chef vient de sa ChefSession. */
	readonly #nextSeq: () => number;

	private constructor(ed: KeyPair, x: KeyPair, inv: Invitation, nextSeq?: () => number) {
		this.ed = ed;
		this.x = x;
		this.invitation = inv;
		if (nextSeq) this.#nextSeq = nextSeq;
		else {
			const seq = new Sequencer();
			this.#nextSeq = () => seq.next();
		}
		this.#receiver = new Member({ me: ed, meX: x, chefEd: inv.chefEd, chefX: inv.chefX });
	}

	/** Lien collé par le joueur : lecture stricte, puis clés neuves. */
	static async fromLink(link: string): Promise<MemberSession> {
		const inv = decodeInvitation(link);
		return new MemberSession(await generateSigningKey(), await generateDhKey(), inv);
	}

	/**
	 * Pour le chef : il lit les trames des membres avec la même logique et émet son état avec le même compteur `seq`
	 * que ses ordres et ses remises de clé. La clé de l'époque 1 est installée tout de suite.
	 */
	static forChef(chef: ChefSession): MemberSession {
		const s = new MemberSession(chef.ed, chef.x, chef.invitation, () => chef.nextSeq());
		s.setGroupKey(chef.epoch, chef.groupKey);
		return s;
	}

	get epoch(): number {
		return this.#receiver.epoch;
	}

	/** Le chef installe lui-même chaque nouvelle clé (il n'en reçoit pas de remise). */
	setGroupKey(epoch: number, key: Uint8Array): void {
		this.#receiver.setGroupKey(epoch, key);
	}

	/** Paramètres de jonction (`Sec-WebSocket-Protocol`), à recalculer à chaque connexion. */
	async joinParams(nowS: number): Promise<JoinParams> {
		const rk = await roomKeys(this.invitation.s);
		return {
			roomId: rk.roomId,
			pub: this.ed.pub,
			t: nowS,
			proof: await joinProof(rk.relayAuth, rk.roomId, this.ed.pub, nowS),
			sig: await sign(this.ed, joinSigData(rk.roomId, this.ed.pub, nowS)),
		};
	}

	/** Présentation au chef depuis la salle d'attente. */
	async hello(content: HelloContent, nowS: number): Promise<Bytes> {
		const shared = await x25519(this.x, this.invitation.chefX);
		if (!shared) throw new Error("clé du chef invalide dans le lien");
		return buildHello({ signer: this.ed, seq: this.#nextSeq(), t: nowS }, this.x.pub, await helloKey(shared, this.ed.pub), content);
	}

	receive(m: Uint8Array, nowS: number): Promise<Received> {
		return this.#receiver.receive(m, nowS);
	}

	/** Code du groupe de l'époque courante (à comparer de vive voix) ; `null` tant qu'aucune clé n'a été remise. La clé ne sort pas d'ici. */
	async groupCode(): Promise<string | null> {
		const k = this.#receiver.groupKey;
		return k ? groupCode(k, this.#receiver.epoch) : null;
	}

	/** Trame d'état chiffrée avec la clé courante ; `null` tant qu'aucune clé n'a été remise. */
	async state(content: StateContent, nowS: number): Promise<Bytes | null> {
		const k = this.#receiver.groupKey;
		if (!k) return null;
		return buildState({ signer: this.ed, seq: this.#nextSeq(), t: nowS }, this.#receiver.epoch, await senderKey(k, this.ed.pub), content);
	}
}
