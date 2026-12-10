// SPDX-License-Identifier: MPL-2.0
// Des données de l'appli aux valeurs de la trame (spec §5.1 et §5.2, architecture §3).
// Seuls les paliers quittent la machine, jamais le pourcentage.

import type { Locomotion } from "./frame.ts";

export const HYSTERESIS_POINTS = 3;
export const PAUSE_AFTER_MS = 10 * 60_000;

/**
 * Palier de santé : 0 (exactement 0 %, au sol ou mort), puis 1/5 à 5/5 par tranches de 20 %.
 * Une baisse s'applique tout de suite ; une hausse seulement 3 points au-dessus du seuil (de 2/5 à 3/5 : plus de
 * 43 %). Le passage à 0 et la sortie de 0 s'appliquent tout de suite.
 */
export function healthTier(percent: number, previous: number | null): number {
	if (!Number.isFinite(percent)) throw new Error("pourcentage invalide");
	const p = Math.min(100, percent);
	if (p <= 0) return 0;
	const base = Math.min(5, Math.max(1, Math.ceil(p / 20)));
	if (previous === null || previous === 0 || base <= previous) return base;
	// Hausse : le palier le plus haut dont le seuil est dépassé de plus de 3 points, sans redescendre.
	const raised = Math.min(5, Math.max(1, Math.ceil((p - HYSTERESIS_POINTS) / 20)));
	return Math.max(previous, raised);
}

/** `state.character.condition` de l'appli (contrat ≥ 1.15.0). */
export type Condition = "alive" | "downed" | "dead" | "unknown";
/** `state.character.locomotion` de l'appli. */
export type AppLocomotion = "seated" | "on_foot" | "eva" | "unknown";

export interface AppSnapshot {
	/** `state.vitals[id=health].percent`, `null` si absent. */
	readonly healthPercent: number | null;
	readonly locomotion: AppLocomotion;
	/** Absent avec une appli < 1.15.0 : ni « au sol », ni mort par événement. */
	readonly condition?: Condition;
}

export interface Vitals {
	readonly health: number | null;
	readonly locomotion: Locomotion | null;
}

/**
 * Valeurs partagées, hors pause. Au sol, la santé est forcément à 0 : « au sol » = santé 0 + posture 3, « mort » =
 * santé 0 + toute autre posture.
 * - `dead` : santé 0, jamais « au sol ».
 * - `downed` : posture « au sol » et santé 0.
 * - santé à 0 sans `dead` (`alive` ou `unknown`) : « au sol » aussi. Le jeu n'envoie pas toujours `ACTOR_DOWNED`,
 *   alors que la mort arrive toujours avec `ACTOR_DEAD`.
 * - sans `condition` (appli < 1.15.0) : santé 0 = mort, comme avant.
 */
export function vitalsFrom(s: AppSnapshot, previousHealth: number | null): Vitals {
	let health = s.healthPercent === null ? null : healthTier(s.healthPercent, previousHealth);
	const app: Locomotion | null = s.locomotion === "unknown" ? null : s.locomotion;
	if (s.condition === "dead") return { health: health === null ? null : 0, locomotion: app };
	const downed = s.condition === "downed" || (s.condition !== undefined && health === 0);
	if (!downed) return { health, locomotion: app };
	if (health !== null) health = 0;
	return { health, locomotion: "downed" };
}

/**
 * Preuve de présence : sans variation des valeurs partagées pendant 10 min, le partage se met en pause. Il ne reprend
 * que par un geste explicite (`resume`). La pause émet toujours (une trame toutes les 3 s), sans les vitaux,
 * sauf « au sol » et la mort qui restent visibles (santé 0, posture « au sol » ou non partagée).
 */
export class Presence {
	#lastKey: string | null = null;
	#lastChangeMs: number;
	#paused = false;

	constructor(nowMs: number) {
		this.#lastChangeMs = nowMs;
	}

	get paused(): boolean {
		return this.#paused;
	}

	/** À appeler à chaque trame avec les valeurs calculées ; rend les valeurs à émettre. */
	apply(v: Vitals, nowMs: number): Vitals & { paused: boolean } {
		const key = `${v.health}|${v.locomotion}`;
		if (key !== this.#lastKey) {
			this.#lastKey = key;
			this.#lastChangeMs = nowMs;
		} else if (!this.#paused && nowMs - this.#lastChangeMs >= PAUSE_AFTER_MS) {
			this.#paused = true;
		}
		if (!this.#paused) return { ...v, paused: false };
		return { health: v.health === 0 ? 0 : null, locomotion: v.locomotion === "downed" ? "downed" : null, paused: true };
	}

	/** Geste explicite du joueur (bouton, touche Stream Deck). */
	resume(nowMs: number): void {
		this.#paused = false;
		this.#lastChangeMs = nowMs;
	}
}
