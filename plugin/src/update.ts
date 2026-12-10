// SPDX-License-Identifier: MPL-2.0
// Mises à jour, comme dans l'appli : vérification au démarrage puis une fois par jour (désactivable), ou à la demande.
// Ne télécharge et n'installe jamais rien : la page annonce la version et son empreinte SHA-256, à comparer avec le
// zip reçu. La version est lue sur le relais déjà utilisé (`GET /v1/version`), qui ne reçoit rien de plus que l'adresse
// IP qu'il voit déjà. Réponse lue strictement : ni texte libre, ni lien. L'annonce est signée par l'auteur
// (`core/src/announce.ts`) : le relais ne fait que la transmettre, une annonce non signée par sa clé est refusée.

import { fromHex, verifyAnnouncement } from "@wingpulse/core";
import { UPDATE_PUBLIC_KEY } from "./update-key.ts";

/** Vérification automatique : au démarrage puis une fois par jour. */
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
export const VERSION_PATH = "/v1/version";
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const HOST = /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/;
const LOOPBACK = /^(127\.0\.0\.1|localhost)(:[0-9]{1,5})?$/;
const MAX_BODY = 512;

export interface Latest {
	version: string;
	sha256: string;
}

/** Réponse brute du relais, avant vérification de la signature. */
export interface SignedLatest extends Latest {
	sig: string;
}

export interface UpdateState {
	current: string;
	/** Vérification automatique activée (réglage gardé dans `memo.json`). */
	auto: boolean;
	/** `unknown` : pas encore vérifié ; `no_relay` : aucun relais connu ; `error` : relais injoignable ou réponse refusée. */
	status: "unknown" | "no_relay" | "up_to_date" | "available" | "error";
	latest: string | null;
	sha256: string | null;
	/** Relais interrogé (celui du groupe, sinon le dernier saisi). */
	host: string | null;
	checkedAt: number | null;
}

/** Compare deux versions `a.b.c` : négatif si a < b, 0 si égales, positif si a > b. */
export function compareVersions(a: string, b: string): number {
	const pa = a.split(".").map((p) => Number.parseInt(p, 10) || 0);
	const pb = b.split(".").map((p) => Number.parseInt(p, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d) return d;
	}
	return 0;
}

/** Lecture stricte de `{ "version": "x.y.z", "sha256": "…", "sig": "…" }` : tout autre champ ou forme est refusé. */
export function parseLatest(raw: string): SignedLatest {
	if (raw.length > MAX_BODY) throw new Error("réponse trop longue");
	const o: unknown = JSON.parse(raw);
	if (typeof o !== "object" || o === null || Array.isArray(o)) throw new Error("réponse invalide");
	const { version, sha256, sig, ...rest } = o as Record<string, unknown>;
	if (Object.keys(rest).length) throw new Error("champ inconnu");
	if (typeof version !== "string" || !VERSION.test(version)) throw new Error("version invalide");
	if (typeof sha256 !== "string" || !SHA256.test(sha256)) throw new Error("empreinte invalide");
	if (typeof sig !== "string" || !SIG.test(sig)) throw new Error("signature absente ou invalide");
	return { version, sha256, sig };
}

/** Adresse de la version sur un relais : https, sauf la boucle locale (démo, relais de test). */
export function versionUrl(host: string): string {
	if (!HOST.test(host)) throw new Error("hôte invalide");
	return `${LOOPBACK.test(host) ? "http" : "https"}://${host}${VERSION_PATH}`;
}

/**
 * Lit la version publiée sur le relais (5 s au plus, en-tête générique, sans cookie ni redirection) et vérifie la
 * signature avec la clé publique de l'auteur (`publicKey` : seulement pour le banc d'essai et les tests).
 */
export async function fetchLatest(host: string, fetchImpl: typeof fetch = fetch, publicKey: Uint8Array = fromHex(UPDATE_PUBLIC_KEY)): Promise<Latest> {
	const r = await fetchImpl(versionUrl(host), {
		headers: { accept: "application/json", "user-agent": "wingpulse" },
		redirect: "error",
		credentials: "omit",
		signal: AbortSignal.timeout(5000),
	});
	if (!r.ok) throw new Error(`relais ${r.status}`);
	const l = parseLatest(await r.text());
	if (!(await verifyAnnouncement(publicKey, l.version, l.sha256, l.sig))) throw new Error("signature refusée");
	return { version: l.version, sha256: l.sha256 };
}

export class UpdateChecker {
	readonly #current: string;
	readonly #host: () => string | null;
	readonly #latest: (host: string) => Promise<Latest>;
	readonly #now: () => number;
	readonly #every: number;
	#auto: boolean;
	readonly #onAuto: (on: boolean) => void;
	#state: Omit<UpdateState, "current" | "auto"> = { status: "unknown", latest: null, sha256: null, host: null, checkedAt: null };
	#timer: ReturnType<typeof setInterval> | undefined;
	/** Sans relais connu au démarrage : on regarde chaque minute (sans réseau) si un groupe en a donné un. */
	#waitHost: ReturnType<typeof setInterval> | undefined;
	#running: Promise<UpdateState> | undefined;

	constructor(o: {
		current: string;
		host: () => string | null;
		auto: boolean;
		onAuto?: (on: boolean) => void;
		latest?: (host: string) => Promise<Latest>;
		/** Clé publique (hexa) qui signe les annonces ; par défaut celle de l'auteur. Banc d'essai seulement. */
		publicKey?: string;
		now?: () => number;
		everyMs?: number;
	}) {
		this.#current = o.current;
		this.#host = o.host;
		this.#auto = o.auto;
		this.#onAuto = o.onAuto ?? (() => {});
		const pub = o.publicKey ? fromHex(o.publicKey) : undefined;
		this.#latest = o.latest ?? ((h) => fetchLatest(h, fetch, pub));
		this.#now = o.now ?? Date.now;
		this.#every = o.everyMs ?? CHECK_EVERY_MS;
	}

	get state(): UpdateState {
		return { current: this.#current, auto: this.#auto, ...this.#state };
	}

	/** Vérifie maintenant (une seule à la fois). Ne lève jamais : échec → `error`, en gardant la dernière réponse connue. */
	check(): Promise<UpdateState> {
		this.#running ??= (async () => {
			await Promise.resolve(); // jamais synchrone : `#running` est posé avant d'être effacé par `finally`
			const host = this.#host();
			const at = this.#now();
			try {
				if (!host) {
					if (!this.#state.latest) this.#state = { ...this.#state, status: "no_relay", host: null, checkedAt: at };
					return this.state;
				}
				const l = await this.#latest(host);
				this.#state = { status: compareVersions(l.version, this.#current) > 0 ? "available" : "up_to_date", latest: l.version, sha256: l.sha256, host, checkedAt: at };
			} catch {
				this.#state = { ...this.#state, status: this.#state.latest ? this.#state.status : "error", host, checkedAt: at };
			} finally {
				this.#running = undefined;
			}
			return this.state;
		})();
		return this.#running;
	}

	setAuto(on: boolean): void {
		this.#auto = on;
		this.#onAuto(on);
		this.#schedule();
		if (on && (this.#state.status === "unknown" || this.#state.status === "no_relay")) void this.check();
	}

	start(): void {
		this.#schedule();
		if (this.#auto) void this.check();
	}

	stop(): void {
		clearInterval(this.#timer);
		clearInterval(this.#waitHost);
		this.#timer = this.#waitHost = undefined;
	}

	#schedule(): void {
		this.stop();
		if (this.#auto) {
			this.#timer = setInterval(() => void this.check(), this.#every);
			this.#timer.unref?.();
			this.#waitHost = setInterval(() => {
				if (this.#state.status === "no_relay" && this.#host()) void this.check();
			}, 60_000);
			this.#waitHost.unref?.();
		}
	}
}
