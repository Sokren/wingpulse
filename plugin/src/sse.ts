// SPDX-License-Identifier: MPL-2.0
// Client SSE de l'appli (`GET /api/v1/events`, jeton dans l'en-tête, jamais dans l'URL). Reconnexion avec délai
// croissant plafonné à 30 s. Événements utilisés : `state`, `page.command` (commandes de la page, remises par l'appli)
// et `plugin.call` (appels d'un autre outil, l'extension Stream Deck, transmis par l'appli).

export interface SseOptions {
	readonly baseUrl: string;
	readonly token: string;
	readonly onState: (json: unknown) => void;
	readonly onStatus?: (s: "connecte" | "coupe" | "refuse") => void;
	/** Commande de la page, déjà vérifiée par l'appli contre `plugin.json` : `{ id, command, args }`. */
	readonly onCommand?: (msg: { id: string; command: string; args: unknown }) => void;
	/** Appel d'un autre outil (`plugin.call`), seulement pour les commandes `external` : `{ id, command, args }`. */
	readonly onCall?: (msg: { id: string; command: string; args: unknown }) => void;
}

export class AppStream {
	readonly #o: SseOptions;
	#abort: AbortController | null = null;
	#stopped = false;
	#delay = 1000;

	constructor(o: SseOptions) {
		this.#o = o;
	}

	start(): void {
		void this.#loop();
	}

	stop(): void {
		this.#stopped = true;
		this.#abort?.abort();
	}

	async #loop(): Promise<void> {
		while (!this.#stopped) {
			this.#abort = new AbortController();
			try {
				const r = await fetch(new URL("/api/v1/events", this.#o.baseUrl), {
					headers: { authorization: `Bearer ${this.#o.token}`, accept: "text/event-stream" },
					signal: this.#abort.signal,
				});
				if (r.status === 401 || r.status === 403) {
					this.#o.onStatus?.("refuse");
					return; // droits retirés : inutile d'insister
				}
				if (!r.ok || !r.body) throw new Error(String(r.status));
				this.#o.onStatus?.("connecte");
				this.#delay = 1000;
				await this.#read(r.body);
			} catch {
				/* coupure : on réessaie */
			}
			if (this.#stopped) return;
			this.#o.onStatus?.("coupe");
			await new Promise((ok) => setTimeout(ok, this.#delay));
			this.#delay = Math.min(30_000, this.#delay * 2);
		}
	}

	async #read(body: ReadableStream<Uint8Array>): Promise<void> {
		const dec = new TextDecoder();
		let buf = "";
		const reader = body.getReader();
		for (;;) {
			const { done, value: chunk } = await reader.read();
			if (done) return;
			buf += dec.decode(chunk, { stream: true });
			if (buf.length > 4_000_000) throw new Error("événement trop gros");
			let i: number;
			while ((i = buf.indexOf("\n\n")) >= 0) {
				const block = buf.slice(0, i);
				buf = buf.slice(i + 2);
				let event = "message";
				const data: string[] = [];
				for (const line of block.split("\n")) {
					if (line.startsWith("event:")) event = line.slice(6).trim();
					else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
				}
				if ((event !== "state" && event !== "page.command" && event !== "plugin.call") || data.length === 0) continue;
				let json: unknown;
				try {
					json = JSON.parse(data.join("\n"));
				} catch {
					continue; // événement illisible : ignoré
				}
				if (event === "state") this.#o.onState(json);
				else if (!isCommand(json)) continue;
				else if (event === "page.command") this.#o.onCommand?.(json);
				else this.#o.onCall?.(json);
			}
		}
	}
}

const ID = /^[0-9a-f]{32}$/;
function isCommand(x: unknown): x is { id: string; command: string; args: unknown } {
	if (typeof x !== "object" || x === null) return false;
	const o = x as Record<string, unknown>;
	return typeof o.id === "string" && ID.test(o.id) && typeof o.command === "string";
}
