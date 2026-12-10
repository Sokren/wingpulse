// SPDX-License-Identifier: MPL-2.0
// Logique des touches et des molettes, sans le kit Elgato (testée sous Node).
// Les touches ne changent qu'avec MES demandes ; les molettes montrent celles des alliés, sans clignotement ni son.

import type { SdKind, SdRequest, SdStatus } from "../../plugin/src/sd-status.ts";

export type { SdKind, SdRequest, SdStatus };
export type Lang = "fr" | "en";
/** État de la liaison avec l'appli et WingPulse. */
export type LinkState = "token" | "badtoken" | "app" | "plugin" | "ok";
export type DialMode = "both" | "medic" | "backup";
/** Commande à envoyer par l'appli. */
export interface Call {
	command: string;
	args?: Record<string, string>;
}
/** Dernier état reçu et son heure de réception (les âges avancent ensuite d'eux-mêmes). */
export interface Received {
	status: SdStatus;
	at: number;
}

/** Appui long : annuler (touches), « je n'y vais plus » (molettes). Une barre se remplit pendant ce temps. */
export const LONG_PRESS_MS = 1000;
/** Part de la barre d'annulation remplie après `ms` d'appui (0 à 1). */
export const holdFill = (ms: number): number => Math.min(1, Math.max(0, ms / LONG_PRESS_MS));
/** Molette sans geste : retour au résumé (ou à la demande tenue). */
export const IDLE_MS = 8000;

const T = {
	fr: {
		medic: "Médecin", backup: "Renfort", press: "appuyer", nobody: "personne", coming: "arrive",
		healedYou: "t'a soigné", isHere: "est là", present: "Présent", shared: "vitaux partagés", paused: "En pause",
		resume: "appuyer", presence: "Présence", token: "Jeton ?", badtoken: "Jeton refusé", app: "Appli ?",
		plugin: "WingPulse ?", out: "Hors groupe", waiting: "Salle d'attente", connecting: "Connexion…", requests: "Demandes",
		waitingN: "en attente", none: "aucune", goMedic: "J'y vais", goBackup: "J'arrive", doneMedic: "✓ Soigné ?",
		doneBackup: "Je suis là ?", you: "tu y vas", someone: "un allié",
	},
	en: {
		medic: "Medic", backup: "Backup", press: "press", nobody: "nobody", coming: "coming",
		healedYou: "healed you", isHere: "is here", present: "Present", shared: "vitals shared", paused: "Paused",
		resume: "press", presence: "Presence", token: "Token?", badtoken: "Token refused", app: "App?",
		plugin: "WingPulse?", out: "Not in a group", waiting: "Waiting room", connecting: "Connecting…", requests: "Calls",
		waitingN: "waiting", none: "none", goMedic: "On my way", goBackup: "Coming", doneMedic: "✓ Healed?",
		doneBackup: "I'm here?", you: "you're going", someone: "an ally",
	},
} as const;
export const texts = (lang: Lang) => T[lang];

export const mmss = (ms: number): string => {
	const s = Math.max(0, Math.floor(ms / 1000));
	return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const age = (ageMs: number, rec: Received, now: number) => ageMs + Math.max(0, now - rec.at);

// ---------- touches ----------

export type Tone = "idle" | "medic" | "backup" | "ok" | "paused" | "off";
/** `logo` : le logo WingPulse (touche Présence). */
export type Icon = "kit" | "flag" | "logo";
export interface KeyFace {
	tone: Tone;
	icon: Icon | null;
	line1: string;
	line2: string;
	/** Barre d'annulation pendant un appui long (0 à 1) ; absente sinon. */
	hold?: number;
}

/** Texte quand la liaison ou le groupe empêche d'agir ; `null` si tout est prêt. */
function blocked(link: LinkState, rec: Received | null, lang: Lang): string | null {
	const t = texts(lang);
	if (link !== "ok") return t[link];
	if (!rec) return t.connecting;
	switch (rec.status.group) {
		case "membre":
			return null;
		case "attente":
			return t.waiting;
		case "connexion":
		case "coupe":
			return t.connecting;
		default:
			return t.out;
	}
}

export function keyFace(kind: SdKind, link: LinkState, rec: Received | null, now: number, lang: Lang): KeyFace {
	const t = texts(lang);
	const icon: Icon = kind === "medic" ? "kit" : "flag";
	const stop = blocked(link, rec, lang);
	if (stop !== null || !rec) return { tone: "off", icon, line1: t[kind], line2: stop ?? "" };
	const s = rec.status;
	if (s.my.closed?.kind === kind && !s.my[kind]) {
		return { tone: "ok", icon: null, line1: `✓ ${s.my.closed.nick ?? t.someone}`, line2: kind === "medic" ? t.healedYou : t.isHere };
	}
	const mine = s.my[kind];
	if (mine) {
		const r = mine.responders;
		const who = !r.length ? t.nobody : r.length > 1 ? `${r[0]} +${r.length - 1}` : `${r[0]} ${t.coming}`;
		return { tone: kind, icon, line1: mmss(age(mine.ageMs, rec, now)), line2: who };
	}
	return { tone: "idle", icon, line1: t[kind], line2: t.press };
}

/** Appui sur une touche médecin / renfort : demander ; appui long : annuler. Rien hors groupe. */
export function keyPress(kind: SdKind, rec: Received | null, long: boolean): Call | null {
	if (!rec || rec.status.group !== "membre") return null;
	const mine = rec.status.my[kind];
	if (long) return mine ? { command: kind === "medic" ? "cancel_medic" : "cancel_backup" } : null;
	return mine ? null : { command: kind === "medic" ? "request_medic" : "request_backup" };
}

/** L'appui long de cette touche annulerait-il une demande ? (sinon, pas de barre) */
export const keyHoldable = (kind: SdKind, rec: Received | null): boolean => keyPress(kind, rec, true) !== null;

export function presenceFace(link: LinkState, rec: Received | null, lang: Lang): KeyFace {
	const t = texts(lang);
	const stop = blocked(link, rec, lang);
	if (stop !== null || !rec) return { tone: "off", icon: "logo", line1: t.presence, line2: stop ?? "" };
	return rec.status.paused
		? { tone: "paused", icon: "logo", line1: t.paused, line2: t.resume }
		: { tone: "idle", icon: "logo", line1: t.present, line2: t.shared };
}

export const presencePress = (rec: Received | null): Call | null => (rec?.status.group === "membre" && rec.status.paused ? { command: "resume" } : null);

// ---------- molettes ----------

export type DialFace =
	| { type: "off"; title: string; text: string }
	| { type: "summary"; title: string; medic: number | null; backup: number | null; none: string; waiting: string }
	| { type: "item"; title: string; kind: SdKind; nick: string; detail: string; pos: string; action: string; mine: boolean; hold?: number };

const keyOf = (r: SdRequest) => `${r.kind}:${r.id}`;

/** Demandes visibles par une molette : médecin d'abord, la plus ancienne en tête. */
export function dialList(mode: DialMode, rec: Received | null): SdRequest[] {
	if (!rec) return [];
	return rec.status.reqs
		.filter((r) => mode === "both" || r.kind === mode)
		.sort((a, b) => (a.kind === b.kind ? b.ageMs - a.ageMs : a.kind === "medic" ? -1 : 1));
}

const answering = (rec: Received, r: SdRequest) => rec.status.answering[r.kind] === r.id;

/**
 * Une molette : résumé (encarts + nombres) ou une demande. Tourner défile ; appui = « J'y vais » / « J'arrive », puis
 * « Soigné » / « Je suis là » sur la demande tenue ; appui long = « Je n'y vais plus ». Après IDLE_MS sans geste,
 * retour au résumé, sauf si la molette tient la demande à laquelle je réponds : elle y revient.
 */
export class DialNav {
	mode: DialMode;
	/** Demande affichée (`kind:id`), `null` : résumé. */
	shown: string | null = null;
	/** Demande tenue : celle à laquelle j'ai répondu depuis cette molette. */
	lock: string | null = null;
	#at = 0;

	constructor(mode: DialMode) {
		this.mode = mode;
	}

	#current(rec: Received | null): { list: SdRequest[]; i: number } {
		const list = dialList(this.mode, rec);
		return { list, i: this.shown === null ? -1 : list.findIndex((r) => keyOf(r) === this.shown) };
	}

	/** Oublie ce qui n'existe plus (demande partie, réponse retirée ailleurs). */
	#clean(rec: Received | null): void {
		const { list } = this.#current(rec);
		if (this.lock && !list.some((r) => keyOf(r) === this.lock && rec && answering(rec, r))) this.lock = null;
		if (this.shown && !list.some((r) => keyOf(r) === this.shown)) this.shown = null;
	}

	turn(ticks: number, rec: Received | null, now: number): void {
		this.#clean(rec);
		const { list, i } = this.#current(rec);
		this.#at = now;
		if (!list.length || ticks === 0) return void (this.shown = null);
		const n = list.length;
		const next = i < 0 ? (ticks > 0 ? ticks - 1 : n + ticks) : i + ticks;
		this.shown = keyOf(list[((next % n) + n) % n]!);
	}

	press(rec: Received | null, now: number): Call | null {
		this.#clean(rec);
		this.#at = now;
		const { list, i } = this.#current(rec);
		if (!rec || rec.status.group !== "membre") return null;
		if (i < 0) {
			if (list.length) this.shown = keyOf(list[0]!);
			return null;
		}
		const r = list[i]!;
		if (answering(rec, r)) {
			this.lock = null;
			return { command: "arrived", args: { kind: r.kind, ally: r.id } };
		}
		this.lock = keyOf(r);
		return { command: "answer", args: { kind: r.kind, ally: r.id } };
	}

	/** L'appui long ferait-il quelque chose (« je n'y vais plus ») ? Sans rien changer. */
	holdable(rec: Received | null): boolean {
		if (!rec) return false;
		const { list, i } = this.#current(rec);
		const r = list[i];
		return !!r && answering(rec, r);
	}

	longPress(rec: Received | null, now: number): Call | null {
		this.#clean(rec);
		this.#at = now;
		const { list, i } = this.#current(rec);
		const r = list[i];
		if (!rec || !r || !answering(rec, r)) return null;
		this.lock = null;
		return { command: "unanswer", args: { kind: r.kind } };
	}

	/** Horloge (1 s) : retour au résumé ou à la demande tenue après IDLE_MS. */
	tick(rec: Received | null, now: number): void {
		this.#clean(rec);
		if (this.shown !== null && now - this.#at >= IDLE_MS) this.shown = this.lock;
	}

	face(link: LinkState, rec: Received | null, now: number, lang: Lang): DialFace {
		const t = texts(lang);
		const title = this.mode === "both" ? t.requests : t[this.mode];
		const stop = blocked(link, rec, lang);
		if (stop !== null || !rec) return { type: "off", title, text: stop ?? "" };
		this.#clean(rec);
		const { list, i } = this.#current(rec);
		const r = list[i];
		if (!r) {
			const count = (k: SdKind) => (this.mode === "both" || this.mode === k ? rec.status.reqs.filter((x) => x.kind === k).length : null);
			return { type: "summary", title, medic: count("medic"), backup: count("backup"), none: t.none, waiting: t.waitingN };
		}
		const mine = answering(rec, r);
		const parts = [r.squad, mmss(age(r.ageMs, rec, now))].filter((x): x is string => !!x);
		if (mine) parts.push(t.you);
		else if (r.responders) parts.push(`${r.responders} ${t.coming}`);
		const action = mine ? (r.kind === "medic" ? t.doneMedic : t.doneBackup) : r.kind === "medic" ? t.goMedic : t.goBackup;
		return { type: "item", title, kind: r.kind, nick: r.nick, detail: parts.join(" · "), pos: `${i + 1}/${list.length}`, action, mine };
	}
}
