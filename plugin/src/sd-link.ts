// SPDX-License-Identifier: MPL-2.0
// Extension Stream Deck.
// - Appels d'autres outils par l'appli (`plugin.call`) : seulement EXTERNAL_COMMANDS et `stream_deck_link`, revérifiés
//   ici même si l'appli les filtre déjà.
// - `stream_deck_link` rend une clé de 128 bits (en mémoire, une seule valide) et le port de la page locale ; la clé
//   ouvre `GET /sd/events`, flux SSE en lecture seule de `SdStatus`, poussé quand il change (l'âge des demandes seul ne
//   compte pas) et répété toutes les 15 s. Une nouvelle clé coupe les flux de l'ancienne.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { runCommand } from "./commands.ts";
import type { GroupEngine } from "./engine.ts";
import type { SdStatus } from "./sd-status.ts";

/** Commandes que l'extension peut appeler (marquées `external` dans `plugin.json`). */
export const EXTERNAL_COMMANDS: ReadonlySet<string> = new Set([
	"request_medic",
	"cancel_medic",
	"request_backup",
	"cancel_backup",
	"resume",
	"answer",
	"unanswer",
	"arrived",
]);
/** Seulement par un appel externe : jamais une commande de la page. */
export const LINK_COMMAND = "stream_deck_link";

/** Ce que le flux écrit : une réponse HTTP (ou un faux, pour les tests). */
export interface SdSink {
	writeHead(status: number, headers: Record<string, string>): unknown;
	write(chunk: string): boolean;
	end(): unknown;
	on(event: "close", fn: () => void): unknown;
}

export interface SdLinkOptions {
	readonly status: () => SdStatus;
	readonly now?: () => number;
	/** Fréquence de calcul de l'état (1 s). */
	readonly tickMs?: number;
	/** Battement : l'état est renvoyé au moins aussi souvent (15 s). */
	readonly heartbeatMs?: number;
}

/** Signature d'un état sans les âges : seul un vrai changement est poussé. */
const signature = (s: SdStatus) => JSON.stringify(s, (k, v: unknown) => (k === "ageMs" ? undefined : v));

export class SdLink {
	readonly #o: SdLinkOptions;
	readonly #now: () => number;
	#port: number | null = null;
	#key: Buffer | null = null;
	readonly #sinks = new Set<SdSink>();
	#timer: ReturnType<typeof setInterval> | null = null;
	#lastSig = "";
	#lastSentMs = 0;

	constructor(o: SdLinkOptions) {
		this.#o = o;
		this.#now = o.now ?? Date.now;
	}

	/** Port de la page locale, connu une fois le serveur lancé. */
	setPort(port: number): void {
		this.#port = port;
	}

	/** Nouvelle clé : remplace l'ancienne et coupe ses flux. */
	issue(): { port: number; key: string } {
		if (this.#port === null) throw new Error("page locale pas encore prête");
		this.closeAll();
		this.#key = randomBytes(16);
		return { port: this.#port, key: this.#key.toString("hex") };
	}

	/** En-tête `Authorization: Bearer <clé>` valide. */
	authorized(header: string | undefined): boolean {
		if (!this.#key || !header?.startsWith("Bearer ")) return false;
		const hex = header.slice(7).trim();
		if (!/^[0-9a-f]{32}$/.test(hex)) return false;
		return timingSafeEqual(Buffer.from(hex, "hex"), this.#key);
	}

	/** Ouvre un flux : en-têtes SSE, état tout de suite. */
	attach(sink: SdSink): void {
		sink.writeHead(200, {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"cross-origin-resource-policy": "same-origin",
		});
		this.#sinks.add(sink);
		sink.on("close", () => {
			this.#sinks.delete(sink);
			if (!this.#sinks.size) this.#stopTimer();
		});
		const s = this.#o.status();
		this.#lastSig = signature(s);
		this.#lastSentMs = this.#now();
		sink.write(frame(s));
		if (!this.#timer) {
			this.#timer = setInterval(() => this.tick(), this.#o.tickMs ?? 1000);
			this.#timer.unref?.();
		}
	}

	/** Pousse l'état s'il a changé, ou le battement. */
	tick(): void {
		if (!this.#sinks.size) return;
		const s = this.#o.status();
		const sig = signature(s);
		const now = this.#now();
		if (sig === this.#lastSig && now - this.#lastSentMs < (this.#o.heartbeatMs ?? 15_000)) return;
		this.#lastSig = sig;
		this.#lastSentMs = now;
		const f = frame(s);
		for (const k of this.#sinks) k.write(f);
	}

	/** Coupe tous les flux (nouvelle clé, arrêt du plugin). */
	closeAll(): void {
		for (const k of [...this.#sinks]) k.end();
		this.#sinks.clear();
		this.#stopTimer();
	}

	#stopTimer(): void {
		if (this.#timer) clearInterval(this.#timer);
		this.#timer = null;
	}
}

const frame = (s: SdStatus) => `event: status\ndata: ${JSON.stringify(s)}\n\n`;

/** Appel d'un autre outil, transmis par l'appli (`plugin.call`). */
export async function runCall(engine: GroupEngine, link: SdLink, command: unknown, args: unknown): Promise<unknown> {
	if (command === LINK_COMMAND) return link.issue();
	if (typeof command !== "string" || !EXTERNAL_COMMANDS.has(command)) throw new Error("commande non autorisée");
	return runCommand(engine, command, args);
}
