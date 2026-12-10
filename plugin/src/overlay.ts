// SPDX-License-Identifier: MPL-2.0
// Overlay de stream. Pur : ce que l'overlay montre, tiré de la vue du moteur, et
// l'historique qui donne l'état d'il y a N secondes (retard choisi par le streamer, le même pour tous).
// Jamais : renfort, rôle, escouade, posture d'un allié, lieu ; jamais un joueur sans données, en pause (sauf au sol ou
// mort), non conforme, ni un allié qui n'a pas accepté d'apparaître.

import { type AllyView, type EngineView, NODATA_MS } from "./engine.ts";

export type OverlayState = "alive" | "downed" | "dead";
export interface OverlayRow {
	nick: string;
	me: boolean;
	/** 1 à 5 si `alive`, `null` sinon. */
	health: number | null;
	state: OverlayState;
	medic: boolean;
}

type Vitals = { health: number | null; locomotion: AllyView["locomotion"]; paused: boolean };
const stateOf = (v: Vitals): OverlayState => (v.locomotion === "downed" ? "downed" : v.health === 0 ? "dead" : "alive");
/** Visible : des données, et pas en pause, sauf au sol ou mort (la mort reste affichée). */
const visible = (v: Vitals): boolean => v.health !== null && (!v.paused || v.health === 0 || v.locomotion === "downed");
const rowOf = (nick: string, me: boolean, v: Vitals, medic: boolean): OverlayRow => {
	const state = stateOf(v);
	return { nick, me, health: state === "alive" ? v.health : null, state, medic: medic && state !== "dead" };
};

export function overlayRows(v: EngineView): OverlayRow[] {
	const rows: OverlayRow[] = [];
	if (visible(v.me)) rows.push(rowOf(v.me.nick, true, v.me, v.me.medicReq));
	if (v.status !== "membre") return rows;
	for (const a of v.allies) {
		if (!a.overlayOk || a.nick === null || a.nonConforme || a.ageMs >= NODATA_MS || !visible(a)) continue;
		rows.push(rowOf(a.nick, false, a, a.medic !== null));
	}
	return rows;
}

/** Lignes datées, les plus vieilles oubliées au-delà de `maxAgeMs` (retard maximal + marge). */
export class OverlayHistory {
	readonly #maxAgeMs: number;
	#entries: { t: number; rows: OverlayRow[] }[] = [];
	constructor(maxAgeMs = 905_000) {
		this.#maxAgeMs = maxAgeMs;
	}
	push(nowMs: number, rows: OverlayRow[]): void {
		this.#entries.push({ t: nowMs, rows });
		const oldest = nowMs - this.#maxAgeMs;
		while (this.#entries.length && this.#entries[0]!.t < oldest) this.#entries.shift();
	}
	/** État d'il y a `delayS` secondes ; `null` si rien d'aussi vieux (jamais l'état plus récent). */
	at(nowMs: number, delayS: number): OverlayRow[] | null {
		const target = nowMs - delayS * 1000;
		let found: OverlayRow[] | null = null;
		for (const e of this.#entries) {
			if (e.t > target) break;
			found = e.rows;
		}
		return found;
	}
}

/** Réglages de l'overlay, gardés dans `memo.json`. Style, fond et échelle sont servis à la page OBS avec les lignes. */
export interface StreamSettings {
	on: boolean;
	port: number;
	/** Retard en secondes, le même pour tous, streamer compris : 0 (immédiat) à 900. */
	delay: number;
	style: "a" | "c";
	bg: boolean;
	scale: 100 | 125 | 150;
	/** Allumé au moins une fois : la pastille de la page reste (grise) une fois éteint. Pas réglable par commande. */
	used: boolean;
	/** Overlay par-dessus le jeu (fenêtre native, jeu en fenêtré sans bordure). Éteint par défaut. */
	game: boolean;
	/** Coin de l'écran où l'overlay par-dessus le jeu se pose (première lettre : t/m/b, seconde : l/r). */
	gameCorner: "tl" | "tr" | "ml" | "mr" | "bl" | "br";
	/** Position choisie à la souris (coin haut-gauche, pixels de l'écran) ; `null` = le coin. */
	gameX: number | null;
	gameY: number | null;
	/** Overlay par-dessus le jeu visible dans OBS et les captures. Caché par défaut. */
	inCapture: boolean;
}
/** Apparence servie à la page OBS à chaque lecture : un changement dans le panneau s'y voit sans toucher à OBS. */
export type OverlayLook = Pick<StreamSettings, "style" | "bg" | "scale">;
export const STREAM_DEFAULTS: StreamSettings = {
	on: false, port: 8790, delay: 60, style: "a", bg: true, scale: 100, used: false, game: false, gameCorner: "tl", gameX: null, gameY: null, inCapture: false,
};
export const DELAY_MAX = 900;

const CHECKS: { [K in keyof StreamSettings]: (v: unknown) => boolean } = {
	on: (v) => typeof v === "boolean",
	port: (v) => Number.isInteger(v) && (v as number) >= 1024 && (v as number) <= 65535,
	delay: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= DELAY_MAX,
	style: (v) => v === "a" || v === "c",
	bg: (v) => typeof v === "boolean",
	scale: (v) => v === 100 || v === 125 || v === 150,
	used: (v) => typeof v === "boolean",
	game: (v) => typeof v === "boolean",
	gameCorner: (v) => v === "tl" || v === "tr" || v === "ml" || v === "mr" || v === "bl" || v === "br",
	gameX: (v) => v === null || (Number.isInteger(v) && Math.abs(v as number) <= 20000),
	gameY: (v) => v === null || (Number.isInteger(v) && Math.abs(v as number) <= 20000),
	inCapture: (v) => typeof v === "boolean",
};
const KEYS = Object.keys(CHECKS) as (keyof StreamSettings)[];

/** Lecture de `memo.json` : chaque champ absent ou faux reprend sa valeur par défaut. */
export function cleanStream(x: unknown): StreamSettings {
	const o = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
	const out = { ...STREAM_DEFAULTS } as Record<keyof StreamSettings, unknown>;
	for (const k of KEYS) if (CHECKS[k](o[k])) out[k] = o[k];
	return out as unknown as StreamSettings;
}

/** Commande `stream` : applique les champs donnés ; une valeur fausse refuse tout le changement. */
export function mergeStream(cur: StreamSettings, patch: Record<string, unknown>): StreamSettings {
	const out = { ...cur } as Record<keyof StreamSettings, unknown>;
	for (const k of KEYS) {
		if (patch[k] === undefined || k === "used") continue;
		if (!CHECKS[k](patch[k])) throw new Error(`paramètre ${k} invalide`);
		out[k] = patch[k];
	}
	return out as unknown as StreamSettings;
}
