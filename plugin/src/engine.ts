// SPDX-License-Identifier: MPL-2.0
// Le moteur du groupe : relie l'état de l'appli, core/ et le relais. Une trame d'état toutes les 3 s (phase tirée au
// hasard), présentation toutes les 10 s en salle d'attente. Clés en mémoire seulement, rien n'est écrit sur disque.

import type { StreamController, StreamState } from "./stream.ts";
import type { UpdateChecker, UpdateState } from "./update.ts";
import {
	type AppSnapshot, type Bytes, type GroupLabel, type Locomotion, type StateContent, BACKUP_TTL_DEFAULT, CLOSE_EXCLUDED, ChefInbox, ChefSession,
	type Announce, GROUP_KINDS, GROUP_NAME, Kind, ORG_NAME, SQUAD_MAX,
	MemberSession, NICK, Presence, medicRequestExpired, ROLE_COUNT, RequestBoard, fingerprint, fromHex, hex, memberId, readHeader, relayUrl,
	vitalsFrom,
} from "@wingpulse/core";
import { RelayLink, SUBPROTOCOL } from "./relay-link.ts";
import { type PreparedSquad, type Template, TEMPLATE_MAX, TEMPLATE_NAME, cleanSquads, cleanTemplates, importTemplate } from "./templates.ts";
export type { PreparedSquad, Template } from "./templates.ts";

export const FRAME_MS = 3000;
export const HELLO_MS = 10_000;
export const STALE_MS = 6000;
export const NODATA_MS = 30_000;
export const BACKUP_TTL_CHOICES = [5, 10, 15, 30, 60] as const;

export type Status = "hors_groupe" | "connexion" | "attente" | "membre" | "coupe" | "exclu" | "refuse";

export interface EngineOptions {
	readonly now?: () => number;
	/** Tests seulement : autorise `ws://` vers 127.0.0.1. */
	readonly allowLoopbackPlaintext?: boolean;
	/** Démo locale seulement : délai avant la pause (30 min sinon). */
	readonly pauseAfterMs?: number;
	/** Dernier relais saisi pour créer un groupe (gardé d'un lancement à l'autre par `memo.ts`), et son enregistrement. */
	readonly lastHost?: string | null;
	readonly onLastHost?: (host: string) => void;
	/** Dernier nom d'orga saisi à la création (gardé par `memo.ts`), et son enregistrement. */
	readonly lastOrg?: string | null;
	readonly onLastOrg?: (org: string) => void;
	/** Mon pseudo et mon rôle gardés d'une session à l'autre (`memo.ts`), et leur enregistrement. */
	readonly profile?: Profile | null;
	readonly onProfile?: (p: Profile) => void;
	/** Escouades préparées (gardées par `memo.ts`) : reprises à chaque création de groupe ; et leur enregistrement. */
	readonly squads?: readonly PreparedSquad[];
	readonly onSquads?: (s: PreparedSquad[]) => void;
	/** Modèles gardés (`memo.ts`) et leur enregistrement. */
	readonly templates?: readonly Template[];
	readonly onTemplates?: (t: Template[]) => void;
}



interface Ally {
	id: string; // member_id hexa
	pub: Bytes;
	fingerprint: string;
	content: StateContent | null;
	lastMs: number;
	nonConforme: boolean;
}

interface Pending {
	pub: Bytes;
	x: Bytes;
	nick: string;
	role: number | null;
	fingerprint: string;
	sinceMs: number;
}

export interface Profile {
	nick: string;
	role: number | null;
}

export class GroupEngine {
	readonly #now: () => number;
	readonly #o: EngineOptions;
	#status: Status = "hors_groupe";
	#profile: Profile = { nick: "Joueur", role: null };
	#overlayOk = false;
	/** Affichage de la page (thème, langue) : « app » = suivre l'appli. En mémoire, comme le profil. */
	#display: DisplayPrefs = { theme: "app", lang: "app" };
	#lastHost: string | null = null;
	#lastOrg: string | null = null;
	/** Vérification des mises à jour (posée par `main.ts`) ; absente dans les tests et la démo. */
	#updates: UpdateChecker | null = null;
	/** Overlay de stream (posé par `main.ts` et la démo) ; absent dans les tests du moteur. */
	#stream: StreamController | null = null;
	/** Langue de l'appli au lancement (`SC_TELEMETRY_LANG`), pour la page ouverte hors de l'appli. */
	#appLang: string | null = null;
	#snapshot: AppSnapshot = { healthPercent: null, locomotion: "unknown" };
	#appStatus: "connecte" | "coupe" | "refuse" | "inconnu" = "inconnu";

	// Groupe en cours
	#session: MemberSession | null = null;
	#chef: ChefSession | null = null;
	#inbox: ChefInbox | null = null;
	#link: RelayLink | null = null;
	#host = "";
	#needsCreate = false;
	#neverOpened = 0;
	#presence: Presence | null = null;
	#prevHealth: number | null = null;
	#board = new RequestBoard();
	#allies = new Map<string, Ally>();
	#pending = new Map<string, Pending>();
	#myId = "";
	#myFp = "";
	/** Code du groupe de l'époque courante (preuve à comparer de vive voix), recalculé à chaque changement de clé. */
	#code: { epoch: number; code: string } | null = null;
	/** Dernière trame d'état envoyée, telle que le relais la reçoit, et ce qu'elle contient (panneau « preuve »). */
	#lastFrame: { hex: string; sent: SentView } | null = null;
	#medicReq = 0;
	#backupReq = 0;
	#backupSinceMs = 0;
	#medicSinceMs = 0;
	#reqCounter = 0;
	#ackMedic: AckState | null = null;
	#ackBackup: AckState | null = null;
	/**
	 * Brouillon 5. Nom de l'orga et escouades (index 0 = escouade 1) : choisis par le chef, appris par les membres dans
	 * les annonces du chef. `#mySquad` : mon escouade (rangé par le chef), répétée dans chacune de mes trames.
	 */
	#org: string | null = null;
	#squads: (GroupLabel | null)[] = new Array<GroupLabel | null>(SQUAD_MAX).fill(null);
	/** Escouades préparées (hors groupe ou en chef) : copiées dans `#squads` à la création, gardées entre les sessions. */
	#prepared: (GroupLabel | null)[] = new Array<GroupLabel | null>(SQUAD_MAX).fill(null);
	#templates: Template[] = [];
	#mySquad = 0;
	/** Chef : rangement voulu de chaque allié (member_id → escouade), et annonces à envoyer en priorité. */
	#assign = new Map<string, number>();
	/** Ordre perso des cartes (glisser-déposer) : identifiants d'alliés, en mémoire le temps du groupe seulement. */
	#order: string[] = [];
	#annQueue: Announce[] = [];
	#annCursor = 0;
	#annFlip = false;
	#assignCursor = 0;
	/** Dernière demande à moi close par un allié (« Iskra est là »), affichée quelques secondes. */
	#closedMine: { kind: "medic" | "backup"; by: string; atMs: number } | null = null;
	/** Pourquoi le relais m'a fermé : 4001 = exclu ou refusé par le chef, 1008 = faute (ou relais ancien). */
	#closeReason: "chef" | "faute" | null = null;
	#wasWaiting = false;
	#backupTtl: number = BACKUP_TTL_DEFAULT;
	#timers: ReturnType<typeof setTimeout | typeof setInterval>[] = [];
	#lastHelloMs = -Infinity;

	constructor(o: EngineOptions = {}) {
		this.#o = o;
		this.#now = o.now ?? (() => Date.now());
		this.#lastHost = o.lastHost ?? null;
		this.#lastOrg = o.lastOrg ?? null;
		if (o.profile) this.#profile = { ...o.profile };
		this.#templates = cleanTemplates(o.templates ?? []);
		for (const q of o.squads ?? [])
			if (Number.isInteger(q.index) && q.index >= 1 && q.index <= SQUAD_MAX && GROUP_KINDS.includes(q.kind) && GROUP_NAME.test(q.name))
				this.#prepared[q.index - 1] = { kind: q.kind, name: q.name };
	}

	// ---------- entrées ----------

	setUpdates(u: UpdateChecker): void {
		this.#updates = u;
	}
	get updates(): UpdateChecker | null {
		return this.#updates;
	}
	setStream(c: StreamController): void {
		this.#stream = c;
	}
	get stream(): StreamController | null {
		return this.#stream;
	}
	/** Relais à interroger pour la version : celui du groupe en cours, sinon le dernier saisi. */
	get knownHost(): string | null {
		return this.#host || this.#lastHost;
	}

	setSnapshot(s: AppSnapshot): void {
		this.#snapshot = s;
	}

	setAppStatus(s: "connecte" | "coupe" | "refuse"): void {
		this.#appStatus = s;
	}

	setProfile(p: Profile): void {
		if (!NICK.test(p.nick)) throw new Error("pseudo : 1 à 16 lettres, chiffres, - ou _");
		if (p.role !== null && !(Number.isInteger(p.role) && p.role >= 0 && p.role < ROLE_COUNT)) throw new Error("rôle invalide");
		const changed = p.nick !== this.#profile.nick || p.role !== this.#profile.role;
		this.#profile = { ...p };
		if (changed) this.#o.onProfile?.({ ...p });
	}

	setDisplay(d: DisplayPrefs): void {
		if (!(DISPLAY_THEMES as readonly string[]).includes(d.theme)) throw new Error("thème inconnu");
		if (!(DISPLAY_LANGS as readonly string[]).includes(d.lang)) throw new Error("langue inconnue");
		this.#display = { theme: d.theme, lang: d.lang };
	}

	setAppLang(lang: string | undefined): void {
		this.#appLang = lang && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(lang) ? lang.slice(0, 2) : null;
	}

	setOverlayOk(ok: boolean): void {
		this.#overlayOk = ok;
	}

	// ---------- groupe ----------

	get inGroup(): boolean {
		return this.#session !== null;
	}

	async createGroup(p: { host: string; maxMembers: number; org?: string; backupTtl?: number }): Promise<void> {
		if (this.inGroup) throw new Error("déjà dans un groupe");
		if (p.backupTtl !== undefined && !(BACKUP_TTL_CHOICES as readonly number[]).includes(p.backupTtl)) throw new Error("durée non proposée");
		if (p.org !== undefined && !ORG_NAME.test(p.org)) throw new Error("nom d'orga invalide");
		const nowS = Math.floor(this.#now() / 1000);
		this.#chef = await ChefSession.create({ host: p.host, nowS, maxMembers: p.maxMembers });
		this.#session = MemberSession.forChef(this.#chef);
		this.#inbox = new ChefInbox(this.#chef.x);
		this.#needsCreate = true;
		await this.#enter(p.host);
		this.#squads = [...this.#prepared];
		if (p.backupTtl !== undefined) this.#backupTtl = p.backupTtl;
		this.#mySquad = this.#firstSquad(); // le créateur rejoint d'office la première escouade
		if (p.org !== undefined) {
			this.#org = p.org;
			if (p.org !== this.#lastOrg) {
				this.#lastOrg = p.org;
				this.#o.onLastOrg?.(p.org);
			}
		}
		this.#status = "membre";
		if (p.host !== this.#lastHost) {
			this.#lastHost = p.host;
			this.#o.onLastHost?.(p.host);
		}
	}

	async joinGroup(link: string): Promise<void> {
		if (this.inGroup) throw new Error("déjà dans un groupe");
		const s = await MemberSession.fromLink(link.trim());
		this.#session = s;
		await this.#enter(s.invitation.host);
		this.#status = "connexion";
	}

	async #enter(host: string): Promise<void> {
		const s = this.#session!;
		this.#host = host;
		this.#myId = hex(await memberId(s.ed.pub));
		this.#myFp = await fingerprint(s.ed.pub);
		this.#presence = new Presence(this.#now(), this.#o.pauseAfterMs);
		this.#board = new RequestBoard();
		const rk = await this.#roomId();
		const link: RelayLink = new RelayLink({
			url: relayUrl(host, rk, this.#o.allowLoopbackPlaintext ? { allowLoopbackPlaintext: true } : {}),
			protocols: () => this.#protocols(),
			onEvent: (e) => {
				// Événement d'une liaison déjà quittée (la fermeture arrive après « Quitter ») : ignoré.
				if (this.#link !== link) return;
				if (e.type === "ouvert") return this.#onOpen();
				if (e.type === "message") return void this.#onMessage(e.bytes);
				this.#onClose(e.code, e.everOpened);
			},
		});
		this.#link = link;
		link.start();
		const phase = Math.floor(Math.random() * FRAME_MS);
		this.#timers.push(setTimeout(() => {
			void this.#tick();
			this.#timers.push(setInterval(() => void this.#tick(), FRAME_MS));
		}, phase));
	}

	async #roomId(): Promise<Bytes> {
		const j = await this.#session!.joinParams(0);
		return j.roomId;
	}

	async #protocols(): Promise<string[]> {
		const j = await this.#session!.joinParams(Math.floor(this.#now() / 1000));
		const p = [SUBPROTOCOL, `pub.${hex(j.pub)}`, `t.${j.t}`, `proof.${hex(j.proof)}`, `sig.${hex(j.sig)}`];
		if (this.#chef && this.#needsCreate) {
			const c = await this.#chef.roomConfig();
			p.push(`create.${hex(c.relayAuth)}.${c.expires}.${c.maxMembers}`);
		}
		return p;
	}

	#onOpen(): void {
		this.#neverOpened = 0;
		this.#needsCreate = false;
		if (!this.#chef && this.#session!.epoch === 0) {
			this.#status = "attente";
			this.#lastHelloMs = -Infinity;
			void this.#sendHello();
		} else this.#status = "membre";
	}

	#onClose(code: number, everOpened: boolean): void {
		if (code === CLOSE_EXCLUDED || code === 1008) {
			this.#closeReason = code === CLOSE_EXCLUDED ? "chef" : "faute";
			this.#wasWaiting = this.#status === "attente";
			this.#status = "exclu";
			this.#stopTimers();
			return;
		}
		if (!everOpened) {
			this.#neverOpened++;
			if (this.#chef) this.#needsCreate = !this.#needsCreate; // relais redémarré : recréer le salon
			if (!this.#chef && this.#neverOpened >= 3) this.#status = "refuse";
		}
		if (this.#status !== "refuse") this.#status = "coupe";
	}

	async #sendHello(): Promise<void> {
		const now = this.#now();
		if (now - this.#lastHelloMs < HELLO_MS || !this.#link?.open) return;
		this.#lastHelloMs = now;
		this.#link.send(await this.#session!.hello({ nick: this.#profile.nick, role: this.#profile.role }, Math.floor(now / 1000)));
	}

	async #onMessage(m: Bytes): Promise<void> {
		const nowMs = this.#now();
		const nowS = Math.floor(nowMs / 1000);
		if (this.#chef && m[1] === Kind.Hello) {
			const h = await this.#inbox!.receive(m, nowS);
			if (h.result === "accepte") {
				const k = hex(h.senderPub);
				if (!this.#pending.has(k)) this.#pending.set(k, { pub: h.senderPub, x: h.memberX, nick: h.content.nick, role: h.content.role, fingerprint: h.fingerprint, sinceMs: nowMs });
			}
			return;
		}
		const r = await this.#session!.receive(m, nowS);
		if (r.result === "cle_installee") {
			this.#status = "membre";
			return;
		}
		if (r.result === "accepte" || r.result === "non_conforme") {
			const id = hex(await memberId(r.senderPub));
			const a = this.#allies.get(id) ?? { id, pub: r.senderPub, fingerprint: await fingerprint(r.senderPub), content: null, lastMs: 0, nonConforme: false };
			a.lastMs = nowMs;
			if (r.result === "accepte") {
				a.content = r.content;
				a.nonConforme = false;
				this.#board.observe(id, r.content, this.#isChefPub(r.senderPub), nowMs);
				this.#closedByAlly(r.content, id, nowMs);
				if (!this.#chef && r.content.announce && this.#isChefPub(r.senderPub)) this.#learn(r.content.announce);
			} else {
				a.content = null; // aucun rendu partiel
				a.nonConforme = true;
			}
			this.#allies.set(id, a);
			return;
		}
		// Le chef voit un membre resté sur une époque dépassée : il lui renvoie la clé courante.
		if (this.#chef && r.result === "ignore" && r.step === 6) {
			const h = readHeader(m);
			for (const o of await this.#chef.rewrapIfStale(h.senderPub, h.epoch, nowS)) this.#link?.send(o.bytes);
		}
	}

	/** Un allié dit « Soigné » / « Je suis là » sur ma demande en cours : je l'annule (spec §5.2, clôture). */
	#closedByAlly(c: StateContent, from: string, nowMs: number): void {
		if (c.ackMedic?.done && hex(c.ackMedic.target) === this.#myId && c.ackMedic.req === this.#medicReq) {
			this.#medicReq = 0;
			this.#closedMine = { kind: "medic", by: from, atMs: nowMs };
		}
		if (c.ackBackup?.done && hex(c.ackBackup.target) === this.#myId && c.ackBackup.req === this.#backupReq) {
			this.#backupReq = 0;
			this.#closedMine = { kind: "backup", by: from, atMs: nowMs };
		}
	}

	/** Membre : ce que le chef annonce (orga, escouades, mon rangement) est gardé jusqu'à l'annonce suivante. */
	#learn(a: Announce): void {
		if (a.type === "org") this.#org = a.name;
		else if (a.type === "squad") this.#squads[a.index - 1] = a.label;
		else if (hex(a.target) === this.#myId) this.#mySquad = a.squad;
	}

	/**
	 * Chef : l'annonce de cette trame. D'abord les changements (file), puis, une trame sur deux, un rangement pas encore
	 * repris par l'allié dans ses trames ; sinon, à tour de rôle, l'orga puis les 6 escouades (~21 s pour tout revoir).
	 */
	#nextAnnounce(): Announce | null {
		if (!this.#chef) return null;
		const q = this.#annQueue.shift();
		if (q) return q;
		this.#annFlip = !this.#annFlip;
		if (this.#annFlip) {
			const late = [...this.#allies.values()].filter((a) => a.content && (a.content.squad ?? 0) !== (this.#assign.get(a.id) ?? 0));
			if (late.length) {
				const a = late[this.#assignCursor++ % late.length]!;
				return { type: "assign", squad: this.#assign.get(a.id) ?? 0, target: fromHex(a.id) };
			}
		}
		for (let n = 0; n <= SQUAD_MAX; n++) {
			const i = this.#annCursor++ % (SQUAD_MAX + 1);
			if (i > 0) return { type: "squad", index: i, label: this.#squads[i - 1]! };
			if (this.#org) return { type: "org", name: this.#org };
		}
		return null;
	}

	#isChefPub(pub: Uint8Array): boolean {
		return hex(pub) === hex(this.#session!.invitation.chefEd);
	}

	async #tick(): Promise<void> {
		if (!this.#session || !this.#link?.open) return;
		const nowMs = this.#now();
		if (this.#status === "attente") return void this.#sendHello();
		const ttl = this.#chef ? this.#backupTtl : this.#board.backupTtlMin;
		if (this.#backupReq && nowMs - this.#backupSinceMs >= ttl * 60_000) this.#backupReq = 0; // le renfort expire
		if (this.#medicReq && medicRequestExpired(this.#medicSinceMs, nowMs)) this.#medicReq = 0; // le médecin expire (30 min)
		this.#board.backup(nowMs); // purge les renforts expirés des alliés
		this.#dropStaleAcks(nowMs);
		const v = vitalsFrom(this.#snapshot, this.#prevHealth);
		if (v.health !== null) this.#prevHealth = v.health;
		const p = this.#presence!.apply(v, nowMs, this.#medicReq !== 0 || this.#backupReq !== 0);
		const content: StateContent = {
			health: p.health,
			locomotion: p.locomotion,
			paused: p.paused,
			role: this.#profile.role,
			overlayOk: this.#overlayOk,
			medicReq: this.#medicReq,
			backupReq: this.#backupReq,
			ackMedic: this.#ackMedic && { target: fromHex(this.#ackMedic.target), req: this.#ackMedic.req, done: !!this.#ackMedic.doneUntilMs },
			ackBackup: this.#ackBackup && { target: fromHex(this.#ackBackup.target), req: this.#ackBackup.req, done: !!this.#ackBackup.doneUntilMs },
			nick: this.#profile.nick,
			backupTtlMin: this.#chef ? this.#backupTtl : 0,
			squad: this.#mySquad,
			announce: this.#nextAnnounce(),
		};
		// Mes propres demandes passent aussi par le tableau : on y voit qui me répond (« Talia en route »).
		if (this.#myId) this.#board.observe(this.#myId, content, !!this.#chef, nowMs);
		const frame = await this.#session.state(content, Math.floor(nowMs / 1000));
		if (!frame) return;
		this.#link.send(frame);
		this.#lastFrame = {
			hex: hex(frame),
			sent: { health: content.health, locomotion: content.locomotion, paused: content.paused, role: content.role, nick: content.nick, medic: content.medicReq !== 0, backup: content.backupReq !== 0 },
		};
		const epoch = this.#session.epoch;
		if (this.#code?.epoch !== epoch) {
			const code = await this.#session.groupCode();
			this.#code = code ? { epoch, code } : null;
		}
	}

	#dropStaleAcks(nowMs: number): void {
		// Une clôture (« Je suis là ») est répétée 15 s puis effacée ; une réponse simple tombe avec sa demande.
		const keep = (list: { from: string; req: number }[], a: AckState | null) =>
			a && (a.doneUntilMs ? nowMs < a.doneUntilMs : list.some((r) => r.from === a.target && r.req === a.req));
		if (!keep(this.#board.medic(), this.#ackMedic)) this.#ackMedic = null;
		if (!keep(this.#board.backup(nowMs), this.#ackBackup)) this.#ackBackup = null;
	}

	#nextReq(): number {
		this.#reqCounter = (this.#reqCounter % 0xffff) + 1;
		return this.#reqCounter;
	}

	// ---------- gestes du joueur ----------

	requestMedic(): void {
		if (!this.#medicReq) {
			this.#medicReq = this.#nextReq();
			this.#medicSinceMs = this.#now();
		}
	}
	cancelMedic(): void {
		this.#medicReq = 0;
	}
	requestBackup(): void {
		if (!this.#backupReq) {
			this.#backupReq = this.#nextReq();
			this.#backupSinceMs = this.#now();
		}
	}
	cancelBackup(): void {
		this.#backupReq = 0;
	}
	/** « J'y vais » (médecin) ou « J'arrive » (renfort) sur la demande en cours de l'allié `allyId`. */
	answer(kind: "medic" | "backup", allyId: string): void {
		const list = kind === "medic" ? this.#board.medic() : this.#board.backup(this.#now());
		const r = list.find((x) => x.from === allyId);
		if (!r) throw new Error("aucune demande en cours pour cet allié");
		if (kind === "medic") this.#ackMedic = { target: allyId, req: r.req };
		else this.#ackBackup = { target: allyId, req: r.req };
	}
	/**
	 * « Soigné » (médecin) ou « Je suis là » (renfort) : je suis sur place, la demande de `allyId` est close pour tout le
	 * groupe. Seulement après avoir répondu « J'y vais » / « J'arrive » à cette demande.
	 */
	arrived(kind: "medic" | "backup", allyId: string): void {
		const a = kind === "medic" ? this.#ackMedic : this.#ackBackup;
		if (!a || a.target !== allyId || a.doneUntilMs) throw new Error("réponds d'abord à cette demande");
		const done: AckState = { target: a.target, req: a.req, doneUntilMs: this.#now() + DONE_REPEAT_MS };
		if (kind === "medic") this.#ackMedic = done;
		else this.#ackBackup = done;
		this.#board.close(kind, a.target, a.req);
	}
	/** Nom de l'orga (chef seulement), 1 à 12 caractères ; annoncé tout de suite puis à tour de rôle. */
	setOrg(name: string): void {
		this.#needChef();
		if (!ORG_NAME.test(name)) throw new Error("nom d'orga invalide");
		this.#org = name;
		this.#annQueue.push({ type: "org", name });
		if (name !== this.#lastOrg) {
			this.#lastOrg = name;
			this.#o.onLastOrg?.(name);
		}
	}
	/** Escouade `index` (1 à 6, chef seulement) : type + nom court, ou `null` pour la supprimer (ses membres en sortent). */
	setSquad(index: number, g: GroupLabel | null): void {
		// Hors groupe : on prépare les escouades du prochain groupe. Dans un groupe : chef seulement.
		if (this.inGroup) this.#needChef();
		if (!(Number.isInteger(index) && index >= 1 && index <= SQUAD_MAX)) throw new Error("escouade inconnue");
		if (g && (!GROUP_KINDS.includes(g.kind) || !GROUP_NAME.test(g.name))) throw new Error("nom d'escouade invalide");
		this.#prepared[index - 1] = g && { kind: g.kind, name: g.name };
		this.#o.onSquads?.(this.#preparedList());
		if (!this.inGroup) return;
		const hadSquads = this.#firstSquad() !== 0;
		this.#squads[index - 1] = g && { kind: g.kind, name: g.name };
		this.#annQueue.push({ type: "squad", index, label: this.#squads[index - 1]! });
		if (!g) {
			for (const [id, sq] of this.#assign) if (sq === index) this.#assign.set(id, 0);
			if (this.#mySquad === index) this.#mySquad = this.#firstSquad(); // le chef passe dans la première qui reste
		} else if (!hadSquads && this.#mySquad === 0) this.#mySquad = index; // première escouade créée : le chef y entre
	}
	/** Numéro de la première escouade existante, 0 s'il n'y en a aucune. */
	#firstSquad(): number {
		return this.#squads.findIndex((q) => q !== null) + 1;
	}
	// ---------- modèles (accueil) ----------

	/** Garde la préparation actuelle (orga donnée + escouades préparées) sous ce nom ; remplace un modèle du même nom. */
	saveTemplate(name: string, org: string | null): void {
		if (!TEMPLATE_NAME.test(name)) throw new Error("nom de modèle invalide");
		if (org !== null && !ORG_NAME.test(org)) throw new Error("nom d'orga invalide");
		this.#putTemplate({ name, org, squads: this.#preparedList() });
	}
	/** Prend ce modèle : ses escouades deviennent la préparation, son orga le nom proposé. Hors groupe seulement. */
	useTemplate(name: string): void {
		if (this.inGroup) throw new Error("quitte le groupe pour changer de modèle");
		const t = this.#templates.find((x) => x.name === name);
		if (!t) throw new Error("modèle inconnu");
		this.#prepared = new Array<GroupLabel | null>(SQUAD_MAX).fill(null);
		for (const q of t.squads) this.#prepared[q.index - 1] = { kind: q.kind, name: q.name };
		this.#o.onSquads?.(this.#preparedList());
		if (t.org && t.org !== this.#lastOrg) {
			this.#lastOrg = t.org;
			this.#o.onLastOrg?.(t.org);
		}
	}
	deleteTemplate(name: string): void {
		if (!this.#templates.some((x) => x.name === name)) throw new Error("modèle inconnu");
		this.#templates = this.#templates.filter((x) => x.name !== name);
		this.#o.onTemplates?.(this.#templates.map((x) => ({ ...x, squads: [...x.squads] })));
	}
	/** Texte collé (export d'un autre chef) : ajouté à la liste, ou remplace le modèle du même nom. */
	importTemplate(text: string): void {
		this.#putTemplate(importTemplate(text));
	}
	#putTemplate(t: Template): void {
		const others = this.#templates.filter((x) => x.name !== t.name);
		if (others.length >= TEMPLATE_MAX) throw new Error("10 modèles au plus : supprimes-en un");
		this.#templates = [...others, { name: t.name, org: t.org, squads: cleanSquads(t.squads) }];
		this.#o.onTemplates?.(this.#templates.map((x) => ({ ...x, squads: [...x.squads] })));
	}

	#preparedList(): PreparedSquad[] {
		return this.#prepared.flatMap((g, i) => (g ? [{ index: i + 1, kind: g.kind, name: g.name }] : []));
	}
	/** Range un allié (ou moi, `allyId` = mon id) dans une escouade existante, ou l'en sort (0). Chef seulement. */
	assignSquad(allyId: string, squad: number): void {
		this.#needChef();
		if (!(Number.isInteger(squad) && squad >= 0 && squad <= SQUAD_MAX) || (squad > 0 && !this.#squads[squad - 1])) throw new Error("escouade inconnue");
		if (allyId === this.#myId) {
			this.#mySquad = squad;
			return;
		}
		if (!this.#allies.has(allyId)) throw new Error("allié inconnu");
		this.#assign.set(allyId, squad);
		this.#annQueue = this.#annQueue.filter((a) => !(a.type === "assign" && hex(a.target) === allyId));
		this.#annQueue.push({ type: "assign", squad, target: fromHex(allyId) });
	}
	unanswer(kind: "medic" | "backup"): void {
		if (kind === "medic") this.#ackMedic = null;
		else this.#ackBackup = null;
	}
	/** Reprise après la pause : seulement par ce geste. */
	resume(): void {
		this.#presence?.resume(this.#now());
	}

	// ---------- gestes du chef ----------

	#needChef(): ChefSession {
		if (!this.#chef) throw new Error("réservé au chef");
		return this.#chef;
	}

	/**
	 * Ordre des cartes choisi par glisser-déposer. Local : jamais envoyé ni écrit sur le disque (les identifiants
	 * changent à chaque groupe), oublié au départ. Partagé par la page du navigateur et l'onglet 🧩.
	 */
	setOrder(ids: string[]): void {
		this.#order = [...new Set(ids)];
	}

	setBackupTtl(min: number): void {
		this.#needChef();
		if (!(BACKUP_TTL_CHOICES as readonly number[]).includes(min)) throw new Error("durée non proposée");
		this.#backupTtl = min;
	}

	#sendAll(outs: { bytes: Bytes; notBeforeS: number }[]): void {
		const nowS = Math.floor(this.#now() / 1000);
		for (const o of outs) {
			const wait = Math.max(0, o.notBeforeS - nowS) * 1000;
			if (wait === 0) this.#link?.send(o.bytes);
			else this.#timers.push(setTimeout(() => this.#link?.send(o.bytes), wait));
		}
	}

	async admit(pubHex: string): Promise<void> {
		const chef = this.#needChef();
		const p = this.#pending.get(pubHex);
		if (!p) throw new Error("personne en attente avec cette clé");
		this.#sendAll(await chef.admit({ pub: p.pub, x: p.x }, Math.floor(this.#now() / 1000)));
		this.#pending.delete(pubHex);
	}

	async refuse(pubHex: string): Promise<void> {
		const chef = this.#needChef();
		const p = this.#pending.get(pubHex);
		if (!p) throw new Error("personne en attente avec cette clé");
		this.#sendAll(await chef.refuse(p.pub, Math.floor(this.#now() / 1000)));
		this.#pending.delete(pubHex);
	}

	async exclude(allyId: string): Promise<void> {
		const chef = this.#needChef();
		const a = this.#allies.get(allyId);
		if (!a) throw new Error("allié inconnu");
		const outs = await chef.exclude(a.pub, Math.floor(this.#now() / 1000));
		this.#session!.setGroupKey(chef.epoch, chef.groupKey);
		this.#sendAll(outs);
		this.#allies.delete(allyId);
		this.#assign.delete(allyId);
		this.#board.forget(allyId);
	}

	// ---------- sortie ----------

	/** `volontaire` : « Quitter le groupe » (1000, le relais oublie le membre). Sinon l'appli s'arrête (4000 : le navigateur n'accepte pas 1001 côté client). */
	async leave(volontaire = true): Promise<void> {
		if (this.#session && this.#link?.open && this.#status === "membre") {
			// Dernière trame : en pause, sans vitaux (spec §7, départ volontaire).
			const nowMs = this.#now();
			const f = await this.#session.state({
				health: null, locomotion: null, paused: true, role: this.#profile.role, overlayOk: false, medicReq: 0, backupReq: 0,
				ackMedic: null, ackBackup: null, nick: this.#profile.nick, backupTtlMin: this.#chef ? this.#backupTtl : 0,
			}, Math.floor(nowMs / 1000));
			if (f) this.#link.send(f);
		}
		this.#reset(volontaire ? 1000 : 4000);
	}

	#stopTimers(): void {
		for (const t of this.#timers) clearTimeout(t as ReturnType<typeof setTimeout>);
		this.#timers = [];
	}

	#reset(code: 1000 | 4000): void {
		this.#stopTimers();
		this.#link?.stop(code);
		this.#chef?.close();
		this.#link = null;
		this.#chef = null;
		this.#inbox = null;
		this.#session = null;
		this.#presence = null;
		this.#allies.clear();
		this.#pending.clear();
		this.#board = new RequestBoard();
		this.#medicReq = this.#backupReq = 0;
		this.#ackMedic = this.#ackBackup = null;
		this.#org = null;
		this.#squads = new Array<GroupLabel | null>(SQUAD_MAX).fill(null);
		this.#mySquad = 0;
		this.#assign.clear();
		this.#order = [];
		this.#annQueue = [];
		this.#annCursor = this.#assignCursor = 0;
		this.#closedMine = null;
		this.#closeReason = null;
		this.#wasWaiting = false;
		this.#code = null;
		this.#lastFrame = null;
		this.#status = "hors_groupe";
	}

	// ---------- vue pour la page locale ----------

	view(): EngineView {
		const nowMs = this.#now();
		const medic = this.#board.medic();
		const backup = this.#board.backup(nowMs);
		const nickOf = (id: string) => (id === this.#myId ? this.#profile.nick : (this.#allies.get(id)?.content?.nick ?? null));
		const v = vitalsFrom(this.#snapshot, this.#prevHealth);
		const ageOf = (r: { sinceMs: number } | undefined) => (r ? Math.max(0, nowMs - r.sinceMs) : 0);
		return {
			display: { ...this.#display },
			appLang: this.#appLang,
			lastHost: this.#lastHost,
			lastOrg: this.#lastOrg,
			update: this.#updates?.state ?? null,
			stream: this.#stream?.state() ?? null,
			status: this.#status,
			app: this.#appStatus,
			isChef: !!this.#chef,
			link: this.#chef ? this.#chef.link : null,
			host: this.#host || null,
			epoch: this.#chef ? this.#chef.epoch : (this.#session?.epoch ?? 0),
			backupTtlMin: this.#chef ? this.#backupTtl : this.#board.backupTtlMin,
			org: this.#org,
			squads: this.#squads.flatMap((g, i) => (g ? [{ index: i + 1, kind: g.kind, name: g.name }] : [])),
			prepared: this.#preparedList(),
			templates: this.#templates.map((x) => ({ ...x, squads: [...x.squads] })),
			order: [...this.#order],
			exclusion: this.#status === "exclu" ? (this.#closeReason === "chef" ? (this.#wasWaiting ? "refused" : "excluded") : "unknown") : null,
			proof: {
				code: this.#code && this.#code.epoch === (this.#session?.epoch ?? 0) ? this.#code.code : null,
				frame: this.#lastFrame?.hex ?? null,
				sent: this.#lastFrame?.sent ?? null,
			},
			me: {
				id: this.#myId || null,
				fingerprint: this.#myFp || null,
				nick: this.#profile.nick,
				role: this.#profile.role,
				squad: this.#mySquad,
				health: v.health,
				locomotion: v.locomotion,
				paused: this.#presence?.paused ?? false,
				overlayOk: this.#overlayOk,
				medicReq: this.#medicReq !== 0,
				backupReq: this.#backupReq !== 0,
				answeringMedic: this.#ackMedic && !this.#ackMedic.doneUntilMs ? this.#ackMedic.target : null,
				answeringBackup: this.#ackBackup && !this.#ackBackup.doneUntilMs ? this.#ackBackup.target : null,
				closedBy: this.#closedMine && nowMs - this.#closedMine.atMs < CLOSED_NOTICE_MS ? { kind: this.#closedMine.kind, nick: nickOf(this.#closedMine.by) } : null,
				medicResponders: this.#medicReq ? (medic.find((r) => r.from === this.#myId)?.responders.map(nickOf).filter((x): x is string => !!x) ?? []) : [],
				backupResponders: this.#backupReq ? (backup.find((r) => r.from === this.#myId)?.responders.map(nickOf).filter((x): x is string => !!x) ?? []) : [],
				medicAgeMs: this.#medicReq ? ageOf(medic.find((r) => r.from === this.#myId)) : null,
				backupAgeMs: this.#backupReq ? ageOf(backup.find((r) => r.from === this.#myId)) : null,
			},
			allies: [...this.#allies.values()]
				.filter((a) => a.id !== this.#myId)
				.map((a) => {
					const m = medic.find((r) => r.from === a.id);
					const b = backup.find((r) => r.from === a.id);
					const c = a.content;
					return {
						id: a.id,
						fingerprint: a.fingerprint,
						ageMs: nowMs - a.lastMs,
						nonConforme: a.nonConforme,
						nick: c?.nick ?? null,
						role: c?.role ?? null,
						squad: c?.squad ?? 0,
						squadWanted: this.#chef ? (this.#assign.get(a.id) ?? 0) : null,
						health: c?.health ?? null,
						locomotion: c?.locomotion ?? null,
						paused: c?.paused ?? false,
						overlayOk: c?.overlayOk ?? false,
						medic: m ? { sinceMs: nowMs - m.sinceMs, responders: m.responders.map(nickOf).filter((x): x is string => !!x) } : null,
						backup: b ? { sinceMs: nowMs - b.sinceMs, responders: b.responders.map(nickOf).filter((x): x is string => !!x) } : null,
					};
				}),
			pending: [...this.#pending.entries()].map(([id, p]) => ({
				id,
				nick: p.nick,
				role: p.role,
				fingerprint: p.fingerprint,
				waitingMs: nowMs - p.sinceMs,
				dupNick: [...this.#allies.values()].some((a) => a.content?.nick === p.nick) || p.nick === this.#profile.nick,
			})),
		};
	}
}

/** Ma réponse en cours ; `doneUntilMs` : clôture (« Je suis là ») répétée jusqu'à cette heure. */
interface AckState {
	target: string;
	req: number;
	doneUntilMs?: number;
}
/** Durée de répétition d'une clôture : 5 trames. */
export const DONE_REPEAT_MS = 15_000;
/** Durée du message « Iskra est là » chez le demandeur. */
const CLOSED_NOTICE_MS = 20_000;

export interface AllyView {
	id: string;
	fingerprint: string;
	ageMs: number;
	nonConforme: boolean;
	nick: string | null;
	role: number | null;
	/** Escouade annoncée par l'allié (0 = aucune) ; chef : celle où il l'a rangé (diffère tant que l'allié ne l'a pas reprise). */
	squad: number;
	squadWanted: number | null;
	health: number | null;
	locomotion: Locomotion | null;
	paused: boolean;
	overlayOk: boolean;
	medic: { sinceMs: number; responders: string[] } | null;
	backup: { sinceMs: number; responders: string[] } | null;
}

/** Contenu de la dernière trame d'état, en clair (ce qui est chiffré dans `proof.frame`). */
export interface SentView {
	health: number | null;
	locomotion: Locomotion | null;
	paused: boolean;
	role: number | null;
	nick: string;
	medic: boolean;
	backup: boolean;
}

export const DISPLAY_THEMES = ["app", "dark", "light"] as const;
export const DISPLAY_LANGS = ["app", "fr", "en"] as const;
export interface DisplayPrefs {
	theme: (typeof DISPLAY_THEMES)[number];
	lang: (typeof DISPLAY_LANGS)[number];
}

export interface EngineView {
	/** Choix d'affichage de la page ; `appLang` : langue de l'appli au lancement du plugin (ou `null`). */
	display: DisplayPrefs;
	appLang: string | null;
	/** Dernier relais saisi pour créer un groupe : prérempli dans le formulaire. */
	lastHost: string | null;
	/** Dernier nom d'orga saisi à la création : prérempli. */
	lastOrg: string | null;
	/** Mises à jour : version installée, dernière publiée sur le relais, empreinte du zip. */
	update: UpdateState | null;
	/** Overlay de stream : réglages, écoute, port pris ; `null` sans overlay. */
	stream: StreamState | null;
	status: Status;
	app: "connecte" | "coupe" | "refuse" | "inconnu";
	isChef: boolean;
	link: string | null;
	host: string | null;
	epoch: number;
	backupTtlMin: number;
	/** Nom de l'orga (`null` : aucun, ou pas encore annoncé par le chef). */
	org: string | null;
	/** Escouades existantes, connues par les annonces du chef (jusqu'à ~21 s pour un nouveau venu). */
	squads: { index: number; kind: GroupLabel["kind"]; name: string }[];
	/** Escouades préparées pour le prochain groupe (et reprises par le chef en cours), gardées entre les sessions. */
	prepared: PreparedSquad[];
	/** Modèles gardés (orga + escouades), à reprendre, exporter ou supprimer depuis l'accueil. */
	templates: Template[];
	/** Ordre perso des cartes (identifiants d'alliés), choisi par glisser-déposer ; vide : ordre d'arrivée. */
	order: string[];
	/** Statut « exclu » : par le chef (4001), refusé en salle d'attente, ou fermeture sans motif connu (1008). */
	exclusion: "excluded" | "refused" | "unknown" | null;
	/** Preuve du chiffrement : code du groupe, dernière trame telle que le relais la reçoit (hexa) et son contenu. */
	proof: { code: string | null; frame: string | null; sent: SentView | null };
	me: {
		id: string | null;
		fingerprint: string | null;
		nick: string;
		role: number | null;
		squad: number;
		health: number | null;
		locomotion: Locomotion | null;
		paused: boolean;
		overlayOk: boolean;
		medicReq: boolean;
		backupReq: boolean;
		answeringMedic: string | null;
		answeringBackup: string | null;
		/** Pseudos des alliés qui ont répondu à ma demande en cours (vide sans demande). */
		medicResponders: string[];
		backupResponders: string[];
		/** Âge de ma demande en cours (ms), `null` sans demande (touches Stream Deck). */
		medicAgeMs: number | null;
		backupAgeMs: number | null;
		/** Ma demande vient d'être close par un allié (« Soigné » / « Je suis là »), pendant 20 s. */
		closedBy: { kind: "medic" | "backup"; nick: string | null } | null;
	};
	allies: AllyView[];
	pending: { id: string; nick: string; role: number | null; fingerprint: string; waitingMs: number; dupNick: boolean }[];
}
