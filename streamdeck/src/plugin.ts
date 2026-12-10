// SPDX-License-Identifier: MPL-2.0
// Extension Stream Deck de WingPulse : branchement du kit Elgato. Toute la logique est dans model.ts / render.ts /
// link.ts (testés sous Node) ; ici, seulement les événements des touches et des molettes.

import streamDeck, {
	type Action,
	type DialDownEvent,
	type DialRotateEvent,
	type DialUpEvent,
	type DidReceiveSettingsEvent,
	type KeyDownEvent,
	type KeyUpEvent,
	SingletonAction,
	type TouchTapEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";
import { Link } from "./link.ts";
import { type Call, type DialMode, DialNav, type KeyFace, LONG_PRESS_MS, type Lang, type Received, type SdKind, holdFill, keyFace, keyHoldable, keyPress, presenceFace, presencePress } from "./model.ts";
import { dataUrl, dialSvg, keySvg } from "./render.ts";

export const UUID = "com.wingpulse.streamdeck";
type GlobalSettings = { token?: string; appUrl?: string; pluginId?: string };
type DialSettings = { mode?: DialMode };

let global: GlobalSettings = {};
let rec: Received | null = null;
const lang = (): Lang => (String(streamDeck.info.application.language).startsWith("fr") ? "fr" : "en");

const link = new Link({
	settings: () => ({ token: global.token ?? "", appUrl: global.appUrl ?? "", pluginId: global.pluginId ?? "" }),
	onState: () => renderAll(),
	onStatus: (r) => {
		rec = r;
		renderAll();
	},
});

/** Dernière image envoyée par action : rien n'est renvoyé s'il n'a pas changé. */
const shown = new Map<string, string>();
// Réglages des actions sans importance pour l'affichage.
type AnyAction = Action<any>;
async function show(action: AnyAction, url: string): Promise<void> {
	if (shown.get(action.id) === url) return;
	shown.set(action.id, url);
	if (action.isKey()) await action.setImage(url);
	else if (action.isDial()) await action.setFeedback({ canvas: url });
}

async function send(c: Call | null, onFail: () => Promise<void>): Promise<void> {
	if (!c) return;
	const r = await link.call(c);
	if (!r.ok) await onFail();
}

/** Rafraîchissement de la barre d'annulation pendant un appui (≈ 12 images par seconde). */
const HOLD_FRAME_MS = 80;

/**
 * Appui court / long d'une touche ou d'une molette : le long part tout seul à LONG_PRESS_MS. Pendant l'appui, les
 * images sont redessinées pour remplir la barre d'annulation ; plus rien ne tourne une fois toutes les touches lâchées.
 */
class Presses {
	readonly #timers = new Map<string, { t: ReturnType<typeof setTimeout>; fired: boolean; start: number }>();
	#anim: ReturnType<typeof setInterval> | null = null;
	down(id: string, long: () => void): void {
		const p = {
			t: setTimeout(() => {
				p.fired = true;
				long();
				this.#frame();
			}, LONG_PRESS_MS),
			fired: false,
			start: Date.now(),
		};
		this.#timers.set(id, p);
		this.#anim ??= setInterval(() => this.#frame(), HOLD_FRAME_MS);
		renderAll();
	}
	/** `true` si c'était un appui court. */
	up(id: string): boolean {
		const p = this.#timers.get(id);
		this.#timers.delete(id);
		this.#frame();
		if (!p) return false;
		clearTimeout(p.t);
		return !p.fired;
	}
	/** Part de la barre remplie pour cette action, ou `undefined` hors appui (ou appui long déjà parti). */
	fill(id: string): number | undefined {
		const p = this.#timers.get(id);
		return p && !p.fired ? holdFill(Date.now() - p.start) : undefined;
	}
	#frame(): void {
		const live = [...this.#timers.values()].some((p) => !p.fired);
		if (!live && this.#anim) {
			clearInterval(this.#anim);
			this.#anim = null;
		}
		renderAll();
	}
}
const presses = new Presses();

class RequestKey extends SingletonAction {
	override readonly manifestId: string;
	readonly kind: SdKind;
	constructor(kind: SdKind) {
		super();
		this.kind = kind;
		this.manifestId = `${UUID}.${kind}`;
	}
	face(id: string): KeyFace {
		const f = keyFace(this.kind, link.state, rec, Date.now(), lang());
		const hold = presses.fill(id);
		return hold !== undefined && keyHoldable(this.kind, rec) ? { ...f, hold } : f;
	}
	override onWillAppear(ev: WillAppearEvent): Promise<void> {
		shown.delete(ev.action.id);
		return show(ev.action, dataUrl(keySvg(this.face(ev.action.id))));
	}
	override onKeyDown(ev: KeyDownEvent): void {
		presses.down(ev.action.id, () => void send(keyPress(this.kind, rec, true), () => ev.action.showAlert()));
	}
	override onKeyUp(ev: KeyUpEvent): void {
		if (presses.up(ev.action.id)) void send(keyPress(this.kind, rec, false), () => ev.action.showAlert());
	}
}

class PresenceKey extends SingletonAction {
	override readonly manifestId = `${UUID}.presence`;
	face(): KeyFace {
		return presenceFace(link.state, rec, lang());
	}
	override onWillAppear(ev: WillAppearEvent): Promise<void> {
		shown.delete(ev.action.id);
		return show(ev.action, dataUrl(keySvg(this.face())));
	}
	override onKeyDown(ev: KeyDownEvent): void {
		void send(presencePress(rec), () => ev.action.showAlert());
	}
}

class RequestsDial extends SingletonAction<DialSettings> {
	override readonly manifestId = `${UUID}.requests`;
	readonly navs = new Map<string, DialNav>();
	nav(id: string, mode?: DialMode): DialNav {
		let n = this.navs.get(id);
		if (!n) this.navs.set(id, (n = new DialNav(mode ?? "both")));
		if (mode) n.mode = mode;
		return n;
	}
	render(id: string, action: AnyAction): Promise<void> {
		const n = this.nav(id);
		const f = n.face(link.state, rec, Date.now(), lang());
		const hold = presses.fill(id);
		return show(action, dataUrl(dialSvg(f.type === "item" && hold !== undefined && n.holdable(rec) ? { ...f, hold } : f)));
	}
	override async onWillAppear(ev: WillAppearEvent<DialSettings>): Promise<void> {
		if (!ev.action.isDial()) return;
		await ev.action.setFeedbackLayout("layouts/canvas.json");
		this.nav(ev.action.id, ev.payload.settings.mode);
		shown.delete(ev.action.id);
		await this.render(ev.action.id, ev.action);
	}
	override onWillDisappear(ev: WillDisappearEvent<DialSettings>): void {
		this.navs.delete(ev.action.id);
		shown.delete(ev.action.id);
	}
	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<DialSettings>): Promise<void> {
		this.nav(ev.action.id, ev.payload.settings.mode ?? "both");
		return this.render(ev.action.id, ev.action);
	}
	override onDialRotate(ev: DialRotateEvent<DialSettings>): Promise<void> {
		this.nav(ev.action.id).turn(ev.payload.ticks, rec, Date.now());
		return this.render(ev.action.id, ev.action);
	}
	#press(id: string, action: AnyAction, long: boolean): void {
		const n = this.nav(id);
		const c = long ? n.longPress(rec, Date.now()) : n.press(rec, Date.now());
		void this.render(id, action);
		void send(c, async () => void (action.isDial() && (await action.showAlert())));
	}
	override onDialDown(ev: DialDownEvent<DialSettings>): void {
		presses.down(ev.action.id, () => this.#press(ev.action.id, ev.action, true));
	}
	override onDialUp(ev: DialUpEvent<DialSettings>): void {
		if (presses.up(ev.action.id)) this.#press(ev.action.id, ev.action, false);
	}
	override onTouchTap(ev: TouchTapEvent<DialSettings>): void {
		this.#press(ev.action.id, ev.action, ev.payload.hold);
	}
}

const medic = new RequestKey("medic");
const backup = new RequestKey("backup");
const presence = new PresenceKey();
const dial = new RequestsDial();

function renderAll(): void {
	for (const k of [medic, backup]) for (const a of k.actions) void show(a, dataUrl(keySvg(k.face(a.id))));
	for (const a of presence.actions) void show(a, dataUrl(keySvg(presence.face())));
	for (const a of dial.actions) void dial.render(a.id, a);
}

// Horloge : durées affichées, retour au résumé des molettes. Rien ne clignote : seuls les chiffres avancent.
setInterval(() => {
	for (const a of dial.actions) dial.nav(a.id).tick(rec, Date.now());
	renderAll();
}, 1000);

for (const a of [medic, backup, presence, dial]) streamDeck.actions.registerAction(a);
streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => {
	global = ev.settings;
	rec = null;
	link.restart();
	renderAll();
});
await streamDeck.connect();
global = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
link.restart();
renderAll();
