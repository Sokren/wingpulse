// SPDX-License-Identifier: MPL-2.0
// Connexion au relais : `wss://` seulement (core/relayUrl), poignée de main dans `Sec-WebSocket-Protocol`,
// reconnexion avec délai croissant plafonné à 30 s. Une fermeture 4001 (exclusion par le chef) ou 1008 (faute) arrête tout.

export const SUBPROTOCOL = "wingpulse.v1";

export type LinkEvent =
	| { type: "ouvert" }
	| { type: "message"; bytes: Uint8Array<ArrayBuffer> }
	| { type: "ferme"; code: number; everOpened: boolean };

export interface LinkOptions {
	readonly url: string;
	/** Jetons à envoyer : recalculés à chaque tentative (la preuve contient l'heure). */
	readonly protocols: (attempt: number) => Promise<string[]>;
	readonly onEvent: (e: LinkEvent) => void;
}

export class RelayLink {
	readonly #o: LinkOptions;
	#ws: WebSocket | null = null;
	#stopped = false;
	#delay = 1000;
	#attempt = 0;
	#timer: ReturnType<typeof setTimeout> | null = null;

	constructor(o: LinkOptions) {
		this.#o = o;
	}

	get open(): boolean {
		return this.#ws?.readyState === WebSocket.OPEN;
	}

	start(): void {
		void this.#connect();
	}

	send(bytes: Uint8Array): boolean {
		if (!this.open) return false;
		this.#ws!.send(bytes);
		return true;
	}

	/**
	 * Ferme le lien. `code` 1000 = départ volontaire (« Quitter le groupe », le relais oublie le membre) ; 4000 = l'appli
	 * s'arrête : le membre reste admis et revient seul au prochain lancement.
	 */
	stop(code: 1000 | 4000 = 1000): void {
		this.#stopped = true;
		if (this.#timer) clearTimeout(this.#timer);
		this.#ws?.close(code);
	}

	async #connect(): Promise<void> {
		if (this.#stopped) return;
		const attempt = this.#attempt++;
		let protocols: string[];
		try {
			protocols = await this.#o.protocols(attempt);
		} catch {
			return this.#retry();
		}
		const ws = new WebSocket(this.#o.url, protocols);
		ws.binaryType = "arraybuffer";
		this.#ws = ws;
		let opened = false;
		ws.onopen = () => {
			if (ws.protocol !== SUBPROTOCOL) return ws.close(1002);
			opened = true;
			this.#delay = 1000;
			this.#o.onEvent({ type: "ouvert" });
		};
		ws.onmessage = (e) => {
			if (e.data instanceof ArrayBuffer && e.data.byteLength === 200) this.#o.onEvent({ type: "message", bytes: new Uint8Array(e.data) });
		};
		ws.onclose = (e) => {
			if (this.#ws !== ws || this.#stopped) return;
			this.#ws = null;
			this.#o.onEvent({ type: "ferme", code: e.code, everOpened: opened });
			if (e.code === 1008 || e.code === 4001 || this.#stopped) return; // exclu (4001) ou coupé pour faute (1008) : pas de reconnexion
			this.#retry();
		};
	}

	#retry(): void {
		if (this.#stopped) return;
		this.#timer = setTimeout(() => void this.#connect(), this.#delay);
		this.#delay = Math.min(30_000, this.#delay * 2);
	}
}
