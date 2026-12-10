// SPDX-License-Identifier: MPL-2.0
// Liaison avec l'appli et WingPulse :
// - appuis : `POST <appli>/api/v1/plugins/<id>/call/<commande>` avec le jeton externe (noté au journal de l'appli) ;
// - état : `stream_deck_link` (une fois) → `{ port, key }`, puis flux SSE `GET http://127.0.0.1:<port>/sd/events`,
//   sans passer par l'appli. Nouvel essai avec une attente croissante ; jeton refusé : on attend un nouveau jeton.
// Le jeton ne part jamais ailleurs que vers l'appli sur cette machine.

import type { SdStatus } from "../../plugin/src/sd-status.ts";
import type { Call, LinkState, Received } from "./model.ts";

export interface LinkSettings {
	token: string;
	appUrl: string;
	pluginId: string;
}
export const DEFAULT_APP_URL = "http://127.0.0.1:8743";
export const DEFAULT_PLUGIN_ID = "WingPulse";
/** Sans rien reçu pendant ce temps (battement : 15 s), le flux est tenu pour coupé. */
export const STREAM_SILENCE_MS = 40_000;
const DELAYS = [1000, 2000, 5000, 10_000, 30_000];

export interface LinkOptions {
	readonly settings: () => LinkSettings;
	readonly onState: (s: LinkState) => void;
	readonly onStatus: (r: Received) => void;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Adresse de l'appli acceptée : seulement cette machine, en http. `null` sinon. */
export function appBase(url: string): URL | null {
	try {
		const u = new URL(url);
		if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname) || !u.port) return null;
		return new URL(`http://${u.hostname}:${u.port}`);
	} catch {
		return null;
	}
}

const PLUGIN_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** État de la liaison selon la réponse de l'appli à un appel. */
export function stateOf(status: number): LinkState {
	if (status === 401 || status === 403) return "badtoken";
	return "plugin"; // 404 (plugin absent, commande inconnue ou jeton non coché : même réponse), 503, 504…
}

function isStatus(x: unknown): x is SdStatus {
	const o = x as SdStatus;
	return !!o && typeof o === "object" && o.v === 1 && typeof o.group === "string" && Array.isArray(o.reqs) && !!o.my && !!o.answering;
}

export class Link {
	readonly #o: LinkOptions;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	#state: LinkState = "token";
	#abort = new AbortController();

	constructor(o: LinkOptions) {
		this.#o = o;
		this.#fetch = o.fetch ?? fetch;
		this.#now = o.now ?? Date.now;
	}

	get state(): LinkState {
		return this.#state;
	}

	#set(s: LinkState): void {
		if (s === this.#state) return;
		this.#state = s;
		this.#o.onState(s);
	}

	/** Démarre la boucle (ou la relance, réglages changés). */
	restart(): void {
		this.#abort.abort();
		this.#abort = new AbortController();
		void this.#loop(this.#abort.signal);
	}

	stop(): void {
		this.#abort.abort();
	}

	#target(command: string): { url: URL; token: string } | null {
		const s = this.#o.settings();
		const base = appBase(s.appUrl || DEFAULT_APP_URL);
		const id = s.pluginId || DEFAULT_PLUGIN_ID;
		if (!s.token || !base || !PLUGIN_ID.test(id)) return null;
		return { url: new URL(`/api/v1/plugins/${encodeURIComponent(id)}/call/${command}`, base), token: s.token };
	}

	async #post(command: string, args: Record<string, string> | undefined, signal?: AbortSignal): Promise<{ ok: true; result: unknown } | { ok: false; state: LinkState; reason?: string }> {
		const t = this.#target(command);
		if (!t) return { ok: false, state: "token" };
		let r: Response;
		try {
			r = await this.#fetch(t.url, {
				method: "POST",
				headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" },
				body: JSON.stringify(args ?? {}),
				...(signal ? { signal } : {}),
			});
		} catch {
			return { ok: false, state: "app" };
		}
		const body = (await r.json().catch(() => ({}))) as { result?: unknown; reason?: unknown };
		if (r.ok) return { ok: true, result: body.result };
		if (r.status === 422) return { ok: false, state: "ok", reason: typeof body.reason === "string" ? body.reason : "échec" };
		return { ok: false, state: stateOf(r.status) };
	}

	/** Appui : envoie la commande. Un refus de WingPulse (422) ne change pas l'état de la liaison. */
	async call(c: Call): Promise<{ ok: boolean; reason?: string }> {
		const r = await this.#post(c.command, c.args);
		if (r.ok) return { ok: true };
		if (r.state !== "ok") {
			this.#set(r.state);
			this.restart();
		}
		return { ok: false, ...(r.reason ? { reason: r.reason } : {}) };
	}

	async #loop(signal: AbortSignal): Promise<void> {
		let attempt = 0;
		const sleep = this.#o.sleep ?? ((ms: number, sig: AbortSignal) => new Promise<void>((ok) => {
			const t = setTimeout(ok, ms);
			sig.addEventListener("abort", () => (clearTimeout(t), ok()), { once: true });
		}));
		while (!signal.aborted) {
			const r = await this.#post("stream_deck_link", undefined, signal);
			if (signal.aborted) return;
			if (r.ok) {
				const res = r.result as { port?: unknown; key?: unknown } | null;
				if (res && Number.isInteger(res.port) && typeof res.key === "string" && /^[0-9a-f]{32}$/.test(res.key)) {
					if (await this.#stream(res.port as number, res.key, signal)) attempt = 0;
				} else this.#set("plugin");
			} else {
				this.#set(r.state);
				if (r.state === "token" || r.state === "badtoken") return; // on attend un nouveau jeton (restart)
			}
			if (signal.aborted) return;
			await sleep(DELAYS[Math.min(attempt++, DELAYS.length - 1)]!, signal);
		}
	}

	/** Lit le flux d'état ; `true` s'il a donné au moins un état. */
	async #stream(port: number, key: string, signal: AbortSignal): Promise<boolean> {
		const watchdog = new AbortController();
		const stop = () => watchdog.abort();
		signal.addEventListener("abort", stop, { once: true });
		let timer = setTimeout(stop, STREAM_SILENCE_MS);
		const alive = () => {
			clearTimeout(timer);
			timer = setTimeout(stop, STREAM_SILENCE_MS);
		};
		let got = false;
		try {
			const r = await this.#fetch(`http://127.0.0.1:${port}/sd/events`, { headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" }, signal: watchdog.signal });
			if (!r.ok || !r.body) {
				this.#set("plugin");
				return false;
			}
			const reader = r.body.getReader();
			const dec = new TextDecoder();
			let buf = "";
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				alive();
				buf += dec.decode(value, { stream: true });
				if (buf.length > 1_000_000) break;
				let i: number;
				while ((i = buf.indexOf("\n\n")) >= 0) {
					const block = buf.slice(0, i);
					buf = buf.slice(i + 2);
					if (!/^event: status$/m.test(block)) continue;
					const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
					let json: unknown;
					try {
						json = JSON.parse(data);
					} catch {
						continue;
					}
					if (!isStatus(json)) continue;
					got = true;
					this.#set("ok");
					this.#o.onStatus({ status: json, at: this.#now() });
				}
			}
		} catch {
			/* coupé : on réessaie */
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", stop);
		}
		if (!signal.aborted) this.#set("plugin");
		return got;
	}
}
