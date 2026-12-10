// SPDX-License-Identifier: MPL-2.0
// Du flux de l'appli à l'instantané du module. LISTE BLANCHE : seuls trois champs sont lus, tout le reste est ignoré,
// même si l'appli le fournit (lieu, mission, CrimeStat, voyants…). Aucun objet de l'appli n'est recopié.

import type { AppLocomotion, AppSnapshot, Condition } from "@wingpulse/core";

const LOCOMOTION: readonly AppLocomotion[] = ["seated", "on_foot", "eva", "unknown"];
const CONDITION: readonly Condition[] = ["alive", "downed", "dead", "unknown"];

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** Événement `state` du SSE `/api/v1/events` (JSON déjà lu). `null` si le format est inattendu. */
export function snapshotFromState(state: unknown): AppSnapshot | null {
	if (!isObj(state)) return null;
	const character = isObj(state.character) ? state.character : undefined;
	let healthPercent: number | null = null;
	const vitals = Array.isArray(state.vitals) ? state.vitals : Array.isArray(character?.vitals) ? character.vitals : [];
	for (const v of vitals) {
		if (isObj(v) && v.id === "health" && v.available === true && typeof v.percent === "number" && Number.isFinite(v.percent)) {
			healthPercent = Math.max(0, Math.min(100, v.percent));
		}
	}
	const loc = character?.locomotion;
	const cond = character?.condition;
	const snap: AppSnapshot = {
		healthPercent,
		locomotion: LOCOMOTION.includes(loc as AppLocomotion) ? (loc as AppLocomotion) : "unknown",
		// Absent avant le contrat 1.15.0 de l'appli : ni « au sol », ni mort par événement.
		...(CONDITION.includes(cond as Condition) ? { condition: cond as Condition } : {}),
	};
	return snap;
}
