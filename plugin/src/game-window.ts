// SPDX-License-Identifier: MPL-2.0
// Overlay par-dessus le jeu : lance WingPulseOverlay.exe (plugin/overlay-window), qui dessine les lignes lues sur
// /api/overlay du serveur de stream (même donnée que la page OBS). Protocole par lignes : le plugin envoie « place »
// et « done » sur l'entrée standard ; le helper répond « pos X Y » sur sa sortie. Son entrée reste ouverte : si le
// plugin s'arrête, le helper se ferme seul (option --stdin-watch). Rien n'est écrit sur le disque.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { StreamSettings } from "./overlay.ts";

export type GameCorner = StreamSettings["gameCorner"];

/** Arguments du helper : port, coin, position libre éventuelle, capture visible ou non (caché à OBS par défaut). */
export function gameWindowArgs(o: { port: number; corner: GameCorner; x?: number | null; y?: number | null; inCapture: boolean }): string[] {
	const at = o.x != null && o.y != null ? ["--x", String(o.x), "--y", String(o.y)] : [];
	return ["--port", String(o.port), "--corner", o.corner, ...at, "--stdin-watch", ...(o.inCapture ? ["--visible-in-capture"] : [])];
}

/** Ligne « pos X Y » du helper (fin de placement). */
export function parsePosLine(line: string): { x: number; y: number } | null {
	const m = /^pos (-?\d+) (-?\d+)$/.exec(line.trim());
	return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

export class GameWindow {
	readonly #exe: string | null;
	#onPosition: ((x: number, y: number) => void) | undefined;
	#proc: ChildProcess | null = null;
	#buffer = "";

	/** `exe` : chemin de WingPulseOverlay.exe, ou null si le helper n'est pas installé (overlay désactivé, sans erreur). */
	constructor(exe: string | null) {
		this.#exe = exe;
	}

	/** Reçoit la position choisie à la souris quand le placement se termine. */
	attach(onPosition: (x: number, y: number) => void): void {
		this.#onPosition = onPosition;
	}

	/** Vrai si le helper est présent sur ce PC (le plugin reste utilisable sans lui). */
	get available(): boolean {
		return this.#exe !== null && existsSync(this.#exe);
	}

	get running(): boolean {
		return this.#proc !== null;
	}

	start(o: { port: number; corner: GameCorner; x?: number | null; y?: number | null; inCapture: boolean }): boolean {
		if (!this.available || this.#exe === null) return false;
		this.stop();
		const proc = spawn(this.#exe, gameWindowArgs(o), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
		proc.stdout?.setEncoding("utf8");
		proc.stdout?.on("data", (chunk: string) => this.#read(chunk));
		const forget = () => {
			if (this.#proc === proc) this.#proc = null;
		};
		proc.on("exit", forget);
		proc.on("error", forget);
		this.#proc = proc;
		return true;
	}

	/** Mode placement à la souris (`true`), ou fin du placement (`false`) : la position arrive par `onPosition`. */
	place(on: boolean): boolean {
		const proc = this.#proc;
		if (!proc?.stdin || proc.stdin.destroyed) return false;
		proc.stdin.write(on ? "place\n" : "done\n");
		return true;
	}

	#read(chunk: string): void {
		this.#buffer += chunk;
		let nl: number;
		while ((nl = this.#buffer.indexOf("\n")) >= 0) {
			const line = this.#buffer.slice(0, nl);
			this.#buffer = this.#buffer.slice(nl + 1);
			const pos = parsePosLine(line);
			if (pos) this.#onPosition?.(pos.x, pos.y);
		}
	}

	/** Ferme le helper : son entrée standard se ferme, il quitte ; sinon on le tue. */
	stop(): void {
		const proc = this.#proc;
		this.#proc = null;
		this.#buffer = "";
		if (!proc) return;
		proc.stdin?.end();
		const kill = setTimeout(() => proc.kill(), 1000);
		kill.unref?.();
		proc.once("exit", () => clearTimeout(kill));
	}
}
