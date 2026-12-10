// SPDX-License-Identifier: MPL-2.0
// Demandes de médecin et de renfort vues par un client (spec §5.2). Rien n'est gardé après la fin d'une demande :
// aucun historique. Le renfort s'efface après `rf_ttl` minutes (option du chef), même si l'émetteur ne le retire pas.
// Brouillon 4 : une réponse « Je suis là » / « Soigné » (`done`) close la demande pour tous ; tant que le demandeur
// répète encore ce numéro (le temps qu'il reçoive la fermeture), elle ne revient pas.

import { type Bytes, hex } from "./bytes.ts";
import { BACKUP_TTL_DEFAULT, type StateContent } from "./frame.ts";

export interface OpenRequest {
	/** `member_id` du demandeur (hexa). */
	readonly from: string;
	readonly req: number;
	/** Première trame reçue portant ce numéro (horloge locale). */
	readonly sinceMs: number;
	/** `member_id` (hexa) des alliés qui ont répondu « J'y vais » / « J'arrive ». */
	readonly responders: readonly string[];
}

interface Slot {
	req: number;
	sinceMs: number;
	responders: Set<string>;
}

export class RequestBoard {
	readonly #medic = new Map<string, Slot>();
	readonly #backup = new Map<string, Slot>();
	/** Demandes closes par « Je suis là » : demandeur → numéro clos (oublié dès qu'il change de numéro). */
	readonly #closedMedic = new Map<string, number>();
	readonly #closedBackup = new Map<string, number>();
	#ttlMin = BACKUP_TTL_DEFAULT;

	/** Durée de vie du renfort en minutes, telle que l'annonce la dernière trame valide du chef. */
	get backupTtlMin(): number {
		return this.#ttlMin;
	}

	/** Trame acceptée de `senderId` (`member_id` hexa). `fromChef` : son `rf_ttl` s'applique au groupe. */
	observe(senderId: string, c: StateContent, fromChef: boolean, nowMs: number): void {
		if (fromChef) this.#ttlMin = c.backupTtlMin;
		track(this.#medic, this.#closedMedic, senderId, c.medicReq, nowMs);
		track(this.#backup, this.#closedBackup, senderId, c.backupReq, nowMs);
		answer(this.#medic, this.#closedMedic, senderId, c.ackMedic);
		answer(this.#backup, this.#closedBackup, senderId, c.ackBackup);
	}

	/** Ce client vient de dire « Je suis là » / « Soigné » : la demande est close chez lui tout de suite. */
	close(kind: "medic" | "backup", from: string, req: number): void {
		const [board, closed] = kind === "medic" ? [this.#medic, this.#closedMedic] : [this.#backup, this.#closedBackup];
		if (board.get(from)?.req === req) board.delete(from);
		closed.set(from, req);
	}

	/** L'allié est parti ou a été exclu : ses demandes et ses réponses disparaissent. */
	forget(senderId: string): void {
		for (const board of [this.#medic, this.#backup]) {
			board.delete(senderId);
			for (const s of board.values()) s.responders.delete(senderId);
		}
		this.#closedMedic.delete(senderId);
		this.#closedBackup.delete(senderId);
	}

	medic(): OpenRequest[] {
		return list(this.#medic);
	}

	backup(nowMs: number): OpenRequest[] {
		const limit = this.#ttlMin * 60_000;
		for (const [k, s] of this.#backup) if (nowMs - s.sinceMs >= limit) this.#backup.delete(k);
		return list(this.#backup);
	}
}

function track(board: Map<string, Slot>, closed: Map<string, number>, from: string, req: number, nowMs: number): void {
	if (closed.has(from) && closed.get(from) !== req) closed.delete(from); // nouvelle demande, ou plus aucune
	const cur = board.get(from);
	if (req === 0 || closed.get(from) === req) board.delete(from);
	else if (!cur || cur.req !== req) board.set(from, { req, sinceMs: nowMs, responders: new Set() });
}

function answer(board: Map<string, Slot>, closed: Map<string, number>, from: string, ack: { target: Bytes; req: number; done?: boolean } | null): void {
	// Une seule réponse de chaque sorte à la fois : on la retire partout ailleurs. Là où elle est déjà, elle garde sa
	// place (les trames reviennent toutes les 3 s ; retirer puis remettre ferait sauter l'ordre des noms).
	const target = ack ? hex(ack.target) : null;
	for (const [k, other] of board) if (!ack || ack.done || k !== target || other.req !== ack.req) other.responders.delete(from);
	if (!ack || target === null) return;
	const s = board.get(target);
	if (ack.done) {
		// « Je suis là » : close pour tous, seulement si c'est bien la demande en cours (ou déjà inconnue ici).
		if (!s || s.req === ack.req) {
			board.delete(target);
			closed.set(target, ack.req);
		}
		return;
	}
	if (s && s.req === ack.req) s.responders.add(from);
}

const list = (board: Map<string, Slot>): OpenRequest[] =>
	[...board].map(([from, s]) => ({ from, req: s.req, sinceMs: s.sinceMs, responders: [...s.responders] })).sort((a, b) => a.sinceMs - b.sinceMs);
