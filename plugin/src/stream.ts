// SPDX-License-Identifier: MPL-2.0
// Overlay de stream : réglages, serveur sur un port fixe, échantillon de la vue
// chaque seconde et retard. Éteint, aucun port n'est ouvert. Port pris : on le dit, le groupe continue.

import type { EngineView } from "./engine.ts";
import type { GameWindow } from "./game-window.ts";
import { type OverlayLook, type OverlayRow, OverlayHistory, type StreamSettings, mergeStream, overlayRows } from "./overlay.ts";
import { type OverlayServer, startOverlayServer } from "./overlay-server.ts";

export const SAMPLE_MS = 1000;

export interface StreamState extends StreamSettings {
	/** Le serveur de l'overlay écoute sur `port`. */
	listening: boolean;
	/** Allumé mais impossible d'ouvrir le port (pris par un autre programme, ou refusé). */
	error: "port_busy" | null;
	/** L'overlay par-dessus le jeu est affiché (helper lancé). */
	gameRunning: boolean;
	/** Placement à la souris en cours (la fenêtre attrape la souris le temps de la mise en place). */
	gamePlacing: boolean;
	/** Le helper est installé sur ce PC. */
	gameAvailable: boolean;
	/** Lignes servies à OBS en ce moment (retard compris), pour l'aperçu de la page ; vide si éteint. */
	rows: OverlayRow[];
	/** Leur nombre : joueurs visibles sur le stream (pastille). */
	visible: number;
}

export class StreamController {
	readonly #uiDir: string;
	readonly #view: () => EngineView;
	readonly #now: () => number;
	readonly #onSave: ((s: StreamSettings) => void) | undefined;
	readonly #game: GameWindow | undefined;
	#settings: StreamSettings;
	#server: OverlayServer | null = null;
	#error: StreamState["error"] = null;
	#history = new OverlayHistory();
	#placing = false;
	/** Dernier échantillon : l'aperçu de la page le lit sans relire la vue du moteur (qui contient cet état : boucle). */
	#lastRows: OverlayRow[] = [];
	#timer: ReturnType<typeof setInterval> | null = null;
	/** Changements de réglage traités un par un (fermer l'ancien port avant d'ouvrir le nouveau). */
	#chain: Promise<void> = Promise.resolve();

	constructor(o: { settings: StreamSettings; uiDir: string; view: () => EngineView; now?: () => number; onSave?: (s: StreamSettings) => void; game?: GameWindow }) {
		this.#settings = { ...o.settings };
		this.#uiDir = o.uiDir;
		this.#view = o.view;
		this.#now = o.now ?? Date.now;
		this.#onSave = o.onSave;
		this.#game = o.game;
		this.#game?.attach((x, y) => this.#placed(x, y));
	}

	async start(): Promise<void> {
		if (this.#settings.on && !this.#settings.used) this.#settings = { ...this.#settings, used: true };
		this.#timer ??= setInterval(() => this.sample(), SAMPLE_MS);
		this.#timer.unref?.();
		await this.#apply();
	}

	async stop(): Promise<void> {
		if (this.#timer) clearInterval(this.#timer);
		this.#timer = null;
		await this.#close();
	}

	/** Commande `stream` : une valeur fausse refuse tout (rien d'enregistré). */
	async set(patch: Record<string, unknown>): Promise<void> {
		// Placement à la souris : « start » attrape la souris le temps de la mise en place, « end » enregistre.
		if (patch.place !== undefined) {
			if (patch.place !== "start" && patch.place !== "end") throw new Error("paramètre place invalide");
			if (patch.place === "start") {
				if (!this.#game?.place(true)) throw new Error("overlay par-dessus le jeu non lancé");
				this.#placing = true;
			} else {
				this.#game?.place(false);
				this.#placing = false;
			}
			return;
		}
		const next = mergeStream(this.#settings, patch);
		if (next.on) next.used = true;
		// « Appliquer » sur un port qui était pris (puis libéré) : on réessaie.
		const reopen =
			next.on !== this.#settings.on ||
			next.port !== this.#settings.port ||
			next.game !== this.#settings.game ||
			next.gameCorner !== this.#settings.gameCorner ||
			next.gameX !== this.#settings.gameX ||
			next.gameY !== this.#settings.gameY ||
			next.inCapture !== this.#settings.inCapture ||
			(next.on && this.#error !== null);
		this.#settings = next;
		this.#onSave?.({ ...next });
		if (!reopen) return;
		this.#chain = this.#chain.then(() => this.#apply());
		await this.#chain;
	}

	/** Fin de placement : le helper a envoyé sa position. Enregistrée sans relancer le helper (il est déjà là). */
	#placed(x: number, y: number): void {
		this.#placing = false;
		this.#settings = { ...this.#settings, gameX: x, gameY: y };
		this.#onSave?.({ ...this.#settings });
	}

	sample(): void {
		const rows = overlayRows(this.#view());
		this.#lastRows = rows;
		this.#history.push(this.#now(), rows);
	}

	/** En direct si le retard est nul ; sinon l'état d'il y a `delay` secondes, ou rien (jamais le direct). */
	rows(): OverlayRow[] {
		if (this.#settings.delay === 0) return overlayRows(this.#view());
		return this.#history.at(this.#now(), this.#settings.delay) ?? [];
	}

	/** Style, fond et échelle du moment, lus par la page OBS à chaque seconde. */
	look(): OverlayLook {
		const { style, bg, scale } = this.#settings;
		return { style, bg, scale };
	}

	state(): StreamState {
		// Jamais `rows()` ici : sans retard il relit la vue du moteur, qui appelle `state()`.
		const rows = !this.#settings.on ? [] : this.#settings.delay === 0 ? this.#lastRows : (this.#history.at(this.#now(), this.#settings.delay) ?? []);
		return {
			...this.#settings,
			listening: this.#server !== null,
			error: this.#error,
			gameRunning: this.#game?.running ?? false,
			gamePlacing: this.#placing,
			gameAvailable: this.#game?.available ?? false,
			rows,
			visible: rows.length,
		};
	}

	async #apply(): Promise<void> {
		await this.#close();
		this.#error = null;
		if (!this.#settings.on) return;
		try {
			this.#server = await startOverlayServer({ port: this.#settings.port, uiDir: this.#uiDir, rows: () => this.rows(), look: () => this.look() });
		} catch {
			this.#error = "port_busy";
			return;
		}
		// Overlay par-dessus le jeu : seulement si le serveur tourne (le helper lit /api/overlay sur ce port).
		if (this.#settings.game) {
			this.#game?.start({
				port: this.#settings.port,
				corner: this.#settings.gameCorner,
				x: this.#settings.gameX,
				y: this.#settings.gameY,
				inCapture: this.#settings.inCapture,
			});
		}
	}

	async #close(): Promise<void> {
		this.#game?.stop();
		this.#placing = false;
		const s = this.#server;
		this.#server = null;
		if (s) await s.close();
	}
}
