// SPDX-License-Identifier: MPL-2.0
// État pour l'extension Stream Deck : ce que les touches et les molettes
// affichent, et rien d'autre. Ni santé, ni posture, ni lien, ni lieu.

import type { EngineView, Status } from "./engine.ts";

export type SdKind = "medic" | "backup";

/** Ma demande en cours : son âge et les pseudos de ceux qui arrivent. */
export interface SdMyRequest {
	ageMs: number;
	responders: string[];
}

/** Demande d'un allié. */
export interface SdRequest {
	id: string;
	kind: SdKind;
	nick: string;
	squad: string | null;
	ageMs: number;
	/** Nombre d'alliés qui y vont (moi compris). */
	responders: number;
}

export interface SdStatus {
	v: 1;
	group: Status;
	paused: boolean;
	my: { medic: SdMyRequest | null; backup: SdMyRequest | null; closed: { kind: SdKind; nick: string | null } | null };
	/** Identifiant de l'allié à qui je réponds, par type. */
	answering: { medic: string | null; backup: string | null };
	reqs: SdRequest[];
}

export function sdStatus(v: EngineView): SdStatus {
	const squadName = (n: number) => v.squads.find((s) => s.index === n)?.name || null;
	const reqs: SdRequest[] = [];
	for (const a of v.allies) {
		if (!a.nick) continue;
		for (const kind of ["medic", "backup"] as const) {
			const r = a[kind];
			if (r) reqs.push({ id: a.id, kind, nick: a.nick, squad: squadName(a.squad), ageMs: r.sinceMs, responders: r.responders.length });
		}
	}
	const me = v.me;
	return {
		v: 1,
		group: v.status,
		paused: me.paused,
		my: {
			medic: me.medicReq ? { ageMs: me.medicAgeMs ?? 0, responders: [...me.medicResponders] } : null,
			backup: me.backupReq ? { ageMs: me.backupAgeMs ?? 0, responders: [...me.backupResponders] } : null,
			closed: me.closedBy ? { kind: me.closedBy.kind, nick: me.closedBy.nick } : null,
		},
		answering: { medic: me.answeringMedic, backup: me.answeringBackup },
		reqs,
	};
}
