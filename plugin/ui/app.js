// SPDX-License-Identifier: MPL-2.0
// Page locale du plugin. Chemins relatifs seulement (la page est aussi servie sous /plugin-pages/<id>/<billet>/ par le
// relais de l'appli vers la tablette). Règle : aucun innerHTML, tout le texte reçu passe par textContent (spec §1).
"use strict";

const STATUS_CLS = { hors_groupe: "", connexion: "warn", attente: "warn", membre: "ok", coupe: "warn", exclu: "bad", refuse: "bad" };
const TTL = [5, 10, 15, 30, 60];

function el(tag, props, ...children) {
	const e = document.createElement(tag);
	for (const [k, v] of Object.entries(props || {})) {
		if (k === "class") e.className = v;
		else if (k === "text") e.textContent = v;
		else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
		else if (k.startsWith("aria-")) e.setAttribute(k, String(v));
		else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v === true ? "" : String(v));
	}
	for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) e.append(typeof c === "string" ? document.createTextNode(c) : c);
	return e;
}

// ---------- langue et thème ----------
// La langue et le thème viennent de l'appli (message `sct.host` du cadre parent, onglet 🧩 et tablette), sauf choix
// contraire dans les réglages du plugin. Hors de l'appli (page ouverte en direct) : langue de l'appli au lancement du
// plugin, sinon celle du navigateur ; thème sombre du plugin.
let lang = pickLang(navigator.language);
/** Texte dans la langue affichée (dictionnaires de i18n.js). */
function t(key, ...args) {
	const v = I18N[lang][key] ?? I18N.en[key] ?? key;
	return typeof v === "function" ? v(...args) : v;
}
const roleName = (i) => t("roles")[i];
const locoName = (k) => t("loco")[k];

/** Couleurs que l'appli transmet, et la variable de la page qu'elles remplacent. */
const HOST_COLORS = { bg: "--bg", panel: "--panel", card: "--panel2", line: "--line", text: "--text", muted: "--muted", accent: "--accent", ok: "--ok", warn: "--warn", bad: "--bad" };
const HEX = /^#[0-9a-f]{6}$/i;
const host = { lang: null, theme: null };
window.addEventListener("message", (e) => {
	// Seulement l'appli qui contient la page : le cadre parent, à la même adresse que la page.
	if (window.parent === window || e.source !== window.parent || e.origin !== location.origin) return;
	const d = e.data;
	if (!d || typeof d !== "object" || d.type !== "sct.host") return;
	if (typeof d.lang === "string" && /^[a-z]{2}$/.test(d.lang)) host.lang = d.lang;
	const th = d.theme;
	if (th && typeof th === "object") {
		const colors = {};
		const src = th.colors && typeof th.colors === "object" ? th.colors : {};
		for (const [k, prop] of Object.entries(HOST_COLORS)) if (typeof src[k] === "string" && HEX.test(src[k])) colors[prop] = src[k];
		host.theme = { scheme: th.scheme === "light" ? "light" : "dark", colors };
	}
	render(last);
});

let appliedDisplay = "";
/** Applique la langue et le thème choisis (réglage du plugin, sinon l'appli). */
function applyDisplay(v) {
	const d = v.display || { theme: "app", lang: "app" };
	lang = pickLang(d.lang === "app" ? host.lang || v.appLang || navigator.language : d.lang);
	const fromApp = d.theme === "app" && host.theme;
	const scheme = d.theme === "app" ? (host.theme ? host.theme.scheme : "dark") : d.theme;
	const key = lang + "|" + scheme + "|" + (fromApp ? JSON.stringify(host.theme.colors) : "");
	if (key === appliedDisplay) return;
	appliedDisplay = key;
	const root = document.documentElement;
	root.lang = lang;
	if (scheme === "light") root.dataset.scheme = "light";
	else delete root.dataset.scheme;
	for (const prop of Object.values(HOST_COLORS)) root.style.removeProperty(prop);
	if (fromApp) for (const [prop, c] of Object.entries(host.theme.colors)) root.style.setProperty(prop, c);
}

let last = null;
let showLink = false;
/** Panneau « preuve du chiffrement », ouvert par le cadenas ; et sa table « voit / ne voit pas ». */
let showProof = false;
let proofTableOpen = false;
let lastFrameHex = "";
let error = "";
/** Exclusion en deux clics (pas de `confirm()`, bloqué quand la page est dans l'onglet de l'appli) : 5 s pour confirmer. */

/** Commande au plugin par le hub de l'appli (`_sct/cmd`, chemin relatif), ou par la page locale en accès direct. */
async function cmd(command, args) {
	error = "";
	try {
		const r = await fetch("_sct/cmd", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command, args: args || {} }) });
		const j = await r.json().catch(() => ({}));
		if (!r.ok) error = reasonIn(lang, j.reason || j.error) || t("refused", r.status);
	} catch {
		error = t("pluginStopped");
	}
	await refresh(true);
}

const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
// Santé 0 : « au sol » si la posture est « au sol », « mort » sinon (spec §5).
const isDowned = (a) => a.locomotion === "downed";
const isDead = (a) => a.health === 0 && !isDowned(a);
const sev = (a) => (isDead(a) ? "dead" : isDowned(a) || a.health === 1 ? "bad" : a.health === 2 ? "warn" : "");

/** Champ avec libellé visible au-dessus et aide facultative en dessous. */
function field(label, input, help) {
	if (!input.id) input.id = "f" + Math.random().toString(36).slice(2, 8);
	return el("div", { class: "field" }, el("label", { for: input.id, text: label }), input, help ? el("span", { class: "help", text: help }) : null);
}

/** Commande dont l'erreur s'affiche dans `box`, près du bouton, et non en haut de la page. */
async function cmdTo(box, command, args) {
	await cmd(command, args);
	if (!box) return !error;
	box.textContent = error;
	const ok = !error;
	error = "";
	render(last);
	return ok;
}

/** Durée du renfort choisie à la création (envoyée avec « Créer le groupe »). */
let createTtl = 10;
/** Erreurs des escouades préparées et des modèles (à l'accueil). */
let prepErrBox = null;

function setupView(v) {
	const nick = el("input", { maxlength: 16, value: v.me.nick, pattern: "[A-Za-z0-9_-]{1,16}", autocomplete: "off", spellcheck: "false" });
	const role = el("select", {}, el("option", { value: "", text: t("noRole") }), t("roles").map((r, i) => el("option", { value: i, text: r, selected: v.me.role === i })));
	const saveProfile = () => cmd("profile", role.value === "" ? { nick: nick.value } : { nick: nick.value, role: Number(role.value) });
	// Pas de bouton : pseudo et rôle partent dès qu'ils changent (fin de saisie, Entrée, choix du rôle) et sont gardés
	// d'un lancement à l'autre ; « ✓ Enregistré » le confirme.
	const saved = el("span", { class: "muted small saved", role: "status" });
	const meErr = el("p", { class: "err", role: "alert" });
	const autoSave = async () => {
		if (!/^[A-Za-z0-9_-]{1,16}$/.test(nick.value)) { saved.textContent = ""; meErr.textContent = t("nickBad"); nick.setAttribute("aria-invalid", "true"); return; }
		nick.removeAttribute("aria-invalid");
		await saveProfile();
		meErr.textContent = error;
		saved.textContent = error ? "" : t("savedOk");
		error = "";
	};
	nick.addEventListener("change", autoSave);
	nick.addEventListener("keydown", (e) => { if (e.key === "Enter") nick.blur(); });
	role.addEventListener("change", autoSave);

	// Rejoindre : bouton grisé tant que la case n'est pas cochée, raison juste en dessous.
	const link = el("input", { class: "wide", placeholder: "wingpulse://…", autocomplete: "off", spellcheck: "false", type: "password" });
	const age15 = el("input", { type: "checkbox" });
	const joinErr = el("p", { class: "err", role: "alert", text: t("needAge") });
	const joinBtn = el("button", { class: "pri", text: t("join"), disabled: true, onclick: async () => {
		await saveProfile();
		error = "";
		await cmdTo(joinErr, "join", { link: link.value });
	} });
	age15.addEventListener("change", () => { joinBtn.disabled = !age15.checked; joinErr.textContent = age15.checked ? "" : t("needAge"); });

	// Créer : un seul bouton doré, grisé tant que la case 18 ans n'est pas cochée.
	const host = el("input", { class: "wide", value: v.lastHost || "", autocomplete: "off", spellcheck: "false" });
	const org = el("input", { id: "orgin", class: "wide", maxlength: 12, value: v.lastOrg || "", pattern: "[A-Za-z0-9_-]{1,12}", autocomplete: "off", spellcheck: "false" });
	const resp = el("input", { type: "checkbox" });
	const createErr = el("p", { class: "err", role: "alert", text: t("needResp") });
	const ttlBtns = TTL.map((m) => el("button", { class: "small", "aria-pressed": createTtl === m, text: m + " min", onclick: () => {
		createTtl = m;
		for (const b of ttlBtns) b.setAttribute("aria-pressed", String(b.textContent === m + " min"));
	} }));
	const createBtn = el("button", { class: "pri", text: t("create"), disabled: true, onclick: async () => {
		if (!ORG_RE.test(org.value.trim())) { createErr.textContent = t("orgNeeded"); org.setAttribute("aria-invalid", "true"); org.focus(); return; }
		org.removeAttribute("aria-invalid");
		await saveProfile();
		error = "";
		await cmdTo(createErr, "create", { host: host.value.trim(), maxMembers: 24, org: org.value.trim(), backupTtl: createTtl });
	} });
	resp.addEventListener("change", () => { createBtn.disabled = !resp.checked; createErr.textContent = resp.checked ? "" : t("needResp"); });
	prepErrBox = el("p", { class: "err", role: "alert" });
	const tplBox = el("div", { id: "tplbox" }, tplPicker(v));
	const prepBox = el("div", { id: "prepbox" }, prepFolds(v));
	prepShown = prepKey(v);
	orgShown = v.lastOrg;

	return el("div", {},
		el("section", { class: "sec me-line" }, el("h2", { text: t("me") }),
			el("div", { class: "row" }, field(t("nick"), nick), field(t("role"), role), saved), meErr),
		el("div", { class: "two" },
			el("section", { class: "sec" }, el("h2", { text: t("createTitle") }),
				el("p", { class: "muted small", text: t("createText") }),
				tplBox,
				field(t("orgLabel"), org, t("orgHelp")),
				field(t("hostLabel"), host, t("hostHelp")),
				prepBox, prepErrBox,
				el("div", { class: "field" }, el("label", { text: t("backupTtl") }), el("div", { class: "row" }, ttlBtns)),
				el("label", {}, resp, t("responsible")), el("br"), createBtn, createErr),
			el("section", { class: "sec join" }, el("h2", { text: t("joinTitle") }),
				el("p", { class: "muted small", text: t("joinText") }),
				field(t("linkLabel"), link),
				el("label", {}, age15, t("age15")), el("br"), joinBtn, joinErr)),
	);
}
// ---------- anneau de santé à 5 paliers (maquette du 28/11) ----------
const NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs, ...kids) {
	const e = document.createElementNS(NS, tag);
	for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
	for (const k of kids) e.append(k);
	return e;
}
const KIT_BAG = "M9 4h6a1 1 0 0 1 1 1v2h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h4V5a1 1 0 0 1 1-1zm1 2v1h4V6z";
const KIT_SIGN = "M11 10h2v2.5h2.5v2H13V17h-2v-2.5H8.5v-2H11z";
/** Trousse de secours (demande de médecin, santé) : jamais une croix rouge, emblème protégé (Conventions de Genève). */
function kitIcon(cls = "kit") {
	return svgEl("svg", { viewBox: "0 0 24 24", class: cls, "aria-hidden": "true" }, svgEl("path", { d: KIT_BAG }), svgEl("path", { class: "sign", d: KIT_SIGN }));
}
const RING_C = 97.4, RING_SEG = RING_C / 5, RING_GAP = 2.2;
const tone = (a) => (isDowned(a) || a.health === 1 ? "bad" : a.health === 2 ? "warn" : a.health === null || isDead(a) ? "muted" : "ok");
/** Santé : 5 arcs allumés jusqu'au palier ; au centre la trousse (contour, jamais pleine) et « n/5 ». */
function ring(a, small) {
	const off = a.paused && !(a.health === 0 || isDowned(a));
	const h = off ? null : a.health;
	const toneCls = off ? "muted" : tone(a);
	const arcs = svgEl("svg", { viewBox: "0 0 36 36", class: "arc", "aria-hidden": "true" });
	for (let i = 0; i < 5; i++)
		arcs.append(svgEl("circle", {
			cx: 18, cy: 18, r: 15.5, fill: "none", "stroke-width": 3.2, pathLength: RING_C,
			"stroke-dasharray": `${RING_SEG - RING_GAP} ${RING_C - RING_SEG + RING_GAP}`, "stroke-dashoffset": -(i * RING_SEG + RING_GAP / 2),
			class: h !== null && i < h ? "seg on" : isDowned(a) ? "seg dim" : "seg",
		}));
	const cross = kitIcon("cross");
	const label = h === null ? (isDowned(a) ? t("ringDowned") : off ? t("ringPause") : t("ringNotShared")) : isDowned(a) ? t("ringDownedLabel") : isDead(a) ? t("ringDead") : t("ringHealth", h);
	return el("div", { class: "ring " + (small ? "sm " : "") + toneCls, role: "img", "aria-label": label }, arcs,
		el("div", { class: "in" }, cross, el("b", { text: h === null ? "—" : h + "/5" }),
			isDowned(a) ? el("small", { text: t("downedTag") }) : isDead(a) ? el("small", { text: t("deadTag") }) : null));
}

// ---------- options : panneau à rubriques et pastille du stream ----------
let chefOpen = false;
/** Panneau d'options : ouvert, rubrique à montrer au prochain dessin, défilement gardé entre deux rafraîchissements. */
let optOpen = false;
let optGoto = null;
/** Rubrique choisie par un raccourci : reste marquée jusqu'au prochain défilement à la main (une rubrique du bas ne peut pas monter en haut). */
let optPicked = null;
/** Options en pleine page (rubriques à gauche) au lieu du panneau ; gardé le temps de la session. */
let optFull = false;
/** Menu rapide de la pastille (réglages du live, le groupe reste visible). */
let quickOpen = false;
let streamAdvOpen = false;
let streamCopied = null;
let updateBusy = false;

function openOptions(sec) {
	optOpen = true;
	quickOpen = false;
	optGoto = sec || "top";
	optPicked = sec || null;
	render(last);
}
function closeOptions() {
	optOpen = false;
	optPicked = null;
	render(last);
}
// Échap ferme le panneau et le menu rapide.
document.addEventListener("keydown", (e) => {
	if (e.key === "Escape" && (optOpen || quickOpen)) {
		optOpen = quickOpen = false;
		render(last);
	}
});
/** Raccourci de la rubrique visible, en haut du panneau. */
function markNav(body) {
	let cur = optPicked;
	if (!cur) for (const s of body.querySelectorAll(".dsec")) if (s.offsetTop - body.scrollTop <= 48) cur = s.dataset.sec;
	// Tout en bas : la dernière rubrique, trop courte pour monter jusqu'en haut du panneau.
	if (!optPicked && body.scrollTop + body.clientHeight >= body.scrollHeight - 2) { const all = body.querySelectorAll(".dsec"); cur = all[all.length - 1]?.dataset.sec ?? cur; }
	cur ??= body.querySelector(".dsec")?.dataset.sec;
	for (const b of document.querySelectorAll(".dnav button")) b.setAttribute("aria-current", String(b.dataset.sec === cur));
}
/** Après chaque dessin : le panneau garde sa position (la page est redessinée chaque seconde) ou va à la rubrique demandée. */
function afterRender() {
	// Ma barre se fixe juste sous la ligne de titre, qui passe sur deux lignes en fenêtre étroite.
	const top = document.querySelector("#app > .top");
	if (top) document.documentElement.style.setProperty("--toph", top.offsetHeight + "px");
	const b = document.querySelector(".drawer .dbody");
	if (!b) return;
	if (optGoto) {
		const s = optGoto === "top" ? null : document.getElementById("opt-" + optGoto);
		b.scrollTop = s ? s.offsetTop : 0;
		optGoto = null;
	}
	markNav(b);
}

const orow = (label, ...ctl) => el("div", { class: "orow" }, el("span", { class: "k", text: label }), el("div", { class: "ctl" }, ...ctl));
const secHead = (title, sub) => [el("h3", { text: title }), sub ? el("p", { class: "sub", text: sub }) : null];
/** Groupe de boutons d'un seul tenant : un choix enfoncé, jamais coupé au milieu. */
const segs = (label, list, current, pick) => el("div", { class: "segs", role: "group", "aria-label": label },
	list.map(([value, text, args]) => el("button", { "aria-pressed": current === value, text, onclick: () => pick(args) })));
const toggle = (on, title, sub, onclick) => el("button", { class: "switch", role: "switch", "aria-checked": on, onclick },
	el("span", { class: "track" }), el("span", { class: "sl" }, el("b", { text: title }), sub ? el("span", { text: sub }) : null));

function profileSection(v) {
	const role = el("select", { "aria-label": t("role"), onchange: () => { role.blur(); cmd("profile", role.value === "" ? { nick: v.me.nick } : { nick: v.me.nick, role: Number(role.value) }); } },
		el("option", { value: "", text: t("noRole") }), t("roles").map((r, i) => el("option", { value: i, text: r, selected: v.me.role === i })));
	return [secHead(t("secProfile"), t("secProfileSub")), orow(t("optNick"), el("b", { text: v.me.nick || "" })), orow(t("role"), role)];
}
function displaySection(v) {
	const d0 = v.display || { theme: "app", lang: "app" };
	const setDisplay = (theme, lng) => cmd("display", { theme, lang: lng });
	const lng = el("select", { "aria-label": t("language"), onchange: () => { lng.blur(); setDisplay(d0.theme, lng.value); } },
		el("option", { value: "app", text: t("langApp"), selected: d0.lang === "app" }),
		LANGS.map((id) => el("option", { value: id, text: I18N[id].langName, selected: d0.lang === id })));
	return [secHead(t("secDisplay"), t("secDisplaySub")),
		orow(t("theme"), segs(t("theme"), [["app", t("themeApp")], ["dark", t("themeDark")], ["light", t("themeLight")]].map(([id, label]) => [id, label, id]), d0.theme, (id) => setDisplay(id, d0.lang))),
		orow(t("language"), lng)];
}
function privacySection(v) {
	return [secHead(t("secPrivacy"), t("secPrivacySub")),
		toggle(v.me.overlayOk, t("privacyAppear"), t("privacyAppearSub"), () => cmd("overlay", { ok: !v.me.overlayOk }))];
}

function optionsDrawer(v) {
	if (!optOpen) return null;
	const inGroup = v.status === "membre";
	const secs = [
		inGroup ? ["profile", t("secProfile"), profileSection(v)] : null,
		["display", t("secDisplay"), displaySection(v)],
		v.stream ? ["stream", t("secStream"), streamSection(v.stream)] : null,
		inGroup ? ["privacy", t("secPrivacy"), privacySection(v)] : null,
		v.update ? ["updates", t("secUpdates"), updatesSection(v.update)] : null,
	].filter(Boolean);
	return {
		cls: "drawer opts" + (optFull ? " full" : ""),
		head: [el("h2", { text: t("options") }),
			el("button", { class: "small expand", "aria-pressed": optFull, title: optFull ? t("optPanel") : t("optFull"), onclick: () => { optFull = !optFull; render(last); } },
				optFull ? "⇥ " + t("optPanel") : "⤢ " + t("optFull")),
			el("button", { class: "small", "aria-label": t("close"), title: t("close"), text: "✕", onclick: closeOptions })],
		nav: secs.map(([id, label]) => el("button", { "data-sec": id, text: label, onclick: () => { optGoto = optPicked = id; afterRender(); } })),
		sections: secs.map(([id, , content]) => el("section", { class: "dsec", id: "opt-" + id, "data-sec": id }, content)),
	};
}
/**
 * Couche du panneau d'options et du menu rapide, hors de #app : la page est redessinée chaque seconde, mais les
 * éléments qui défilent (.dbody, .quick) restent les mêmes et seul leur contenu change. Le navigateur garde donc la
 * position, le glisser de l'ascenseur et le défilement doux (avant : remplacés, ils revenaient en arrière).
 */
const layer = { root: null, scrim: null, drawer: null, head: null, nav: null, body: null, quick: null };
function syncLayers(v) {
	if (!layer.root) document.body.append((layer.root = el("div", { id: "layers" })));
	const d = optionsDrawer(v);
	if (!d && layer.drawer) {
		layer.scrim.remove();
		layer.drawer.remove();
		layer.drawer = null;
	} else if (d) {
		if (!layer.drawer) {
			layer.scrim = el("div", { class: "scrim", onclick: closeOptions });
			layer.head = el("div", { class: "dhead" });
			layer.nav = el("nav", { class: "dnav", "aria-label": t("options") });
			layer.body = el("div", { class: "dbody", onscroll: () => markNav(layer.body) });
			// Défilement à la main (molette, doigt, clavier, ascenseur) : le marquage suit de nouveau la position.
			for (const ev of ["wheel", "touchstart", "keydown", "pointerdown"]) layer.body.addEventListener(ev, () => { optPicked = null; }, { passive: true });
			layer.drawer = el("aside", { role: "dialog", "aria-modal": "true" }, layer.head, el("div", { class: "dmain" }, layer.nav, layer.body));
			layer.root.append(layer.scrim, layer.drawer);
		}
		layer.drawer.className = d.cls;
		layer.drawer.setAttribute("aria-label", t("options"));
		layer.head.replaceChildren(...d.head.flat(Infinity));
		layer.nav.replaceChildren(...d.nav.flat(Infinity));
		layer.body.replaceChildren(...d.sections.flat(Infinity));
	}
	const q = quickStream(v);
	if (!q && layer.quick) {
		layer.quick.remove();
		layer.quick = null;
	} else if (q) {
		if (!layer.quick) layer.root.append((layer.quick = el("div", { class: "quick opts", role: "dialog" })));
		layer.quick.setAttribute("aria-label", t("streamTitle"));
		layer.quick.replaceChildren(...q.flat(Infinity));
	}
	document.documentElement.classList.toggle("noscroll", !!d);
}

// ---------- overlay de stream (OBS) ----------
const fmtDelay = (d) => (d >= 120 && d % 60 === 0 ? d / 60 + " min" : d + " s");
const setStream = (args) => cmd("stream", args);
/**
 * Pastille du stream, dans la barre du haut : rouge à l'antenne (retard, joueurs visibles), orange si le port est pris,
 * grise une fois éteint ; absente tant que l'overlay n'a jamais été allumé (il s'allume alors dans les options).
 */
function streamPill(v) {
	const s = v.stream;
	if (!s || !(s.on || s.used)) return null;
	const state = !s.on ? "off" : s.error ? "busy" : "live";
	const text = state === "off" ? t("pillOff") : state === "busy" ? t("pillBusy") : t("pillLive", s.delay === 0 ? t("pillNow") : fmtDelay(s.delay));
	return el("button", { class: "pill " + state, "aria-haspopup": "dialog", "aria-expanded": quickOpen, title: state === "live" ? t("pillTip", s.visible) : t("streamTitle"),
		onclick: () => { quickOpen = !quickOpen; optOpen = false; render(last); } },
		el("span", { class: "dot" }), text, state === "live" ? el("span", { class: "n", text: " · " + t("pillVisible", s.visible) }) : null);
}
function streamStatus(s) {
	if (!s.on) return el("div", { class: "ostatus off", text: t("streamOffShort") });
	if (s.error) return el("div", { class: "ostatus busy", role: "alert" }, t("streamBusy", s.port) + " ",
		el("button", { class: "linkbtn", text: t("streamAdvanced"), onclick: () => { streamAdvOpen = true; openOptions("stream"); } }));
	return el("div", { class: "ostatus live", text: t("streamLive", s.delay === 0 ? t("liveNow") : t("delayOf", fmtDelay(s.delay)), s.visible) });
}
function delayControl(s) {
	const quick = [0, 30, 60, 120];
	const isCustom = !quick.includes(s.delay);
	const custom = el("input", { type: "number", class: "num", min: 0, max: 900, step: 1, placeholder: "s", value: isCustom ? s.delay : "", "aria-label": t("streamCustom"),
		onchange: () => { if (custom.value !== "") setStream({ delay: Math.max(0, Math.min(900, Math.round(Number(custom.value)))) }); custom.blur(); } });
	return [segs(t("streamDelay"), quick.map((n) => [n, n === 0 ? t("streamNow") : fmtDelay(n), { delay: n }]), s.delay, setStream),
		el("div", { class: "custom" + (isCustom ? " on" : "") }, t("streamOr"), custom, t("streamSeconds"))];
}
const lookRows = (s) => [
	orow(t("streamStyle"), segs(t("streamStyle"), [["a", t("streamStyleA"), { style: "a", bg: true }], ["c", t("streamStyleC"), { style: "c", bg: false }]], s.style, setStream)),
	orow(t("streamBg"), segs(t("streamBg"), [[true, t("streamBgDark"), { bg: true }], [false, t("streamBgNone"), { bg: false }]], s.bg, setStream)),
	orow(t("streamScale"), segs(t("streamScale"), [100, 125, 150].map((n) => [n, n + " %", { scale: n }]), s.scale, setStream)),
];
/** Overlay par-dessus le jeu : fenêtre native (helper), coin et visibilité dans OBS. Éteint par défaut. */
function gameSection(s) {
	const spots = [["tl", t("gameTl")], ["tr", t("gameTr")], ["ml", t("gameMl")], ["mr", t("gameMr")], ["bl", t("gameBl")], ["br", t("gameBr")]];
	const placed = s.gameX !== null && s.gameY !== null;
	return [
		toggle(s.game, t("gameTitle"), t("gameSub"), () => setStream({ game: !s.game })),
		s.game && !s.gameAvailable ? el("p", { class: "help bad", role: "alert", text: t("gameMissing") }) : null,
		orow(t("gameCorner"), segs(t("gameCorner"), spots.map(([v, label]) => [v, label, { gameCorner: v, gameX: null, gameY: null }]), placed ? null : s.gameCorner, setStream)),
		s.game && s.gameRunning ? orow(t("gamePlace"),
			s.gamePlacing
				? el("button", { class: "small pri", text: t("gamePlaceEnd"), onclick: () => setStream({ place: "end" }) })
				: el("button", { class: "small", text: t("gamePlaceStart"), onclick: () => setStream({ place: "start" }) }),
			s.gamePlacing ? el("span", { class: "help", text: t("gamePlacingHint") }) : null,
			placed ? el("button", { class: "linkbtn", text: t("gameReset"), onclick: () => setStream({ gameX: null, gameY: null }) }) : null) : null,
		toggle(s.inCapture, t("gameCapture"), t("gameCaptureSub"), () => setStream({ inCapture: !s.inCapture })),
	];
}
/** Aperçu : les lignes servies à OBS en ce moment (retard compris), dessinées comme la page OBS. */
function overlayPreview(s) {
	const ov = el("div", { class: "ov v" + s.style.toUpperCase() + (s.style === "a" ? (s.bg ? "" : " nobg") : s.bg ? " bg" : "") });
	ov.style.setProperty("--os", String((0.7 * s.scale) / 100));
	for (const r of s.rows) {
		const p = el("div", { class: "pr" + (r.me ? " self" : "") }, el("span", { class: "nm", text: r.nick }), el("span", { class: "gap" }));
		if (r.state === "dead") { p.classList.add("hdead"); p.append(el("span", { class: "st", text: t("deadTag") })); ov.append(p); continue; }
		if (r.medic) p.append(svgEl("svg", { viewBox: "0 0 24 24", class: "pk" }, svgEl("path", { class: "bag", d: KIT_BAG }), svgEl("path", { class: "sign", d: KIT_SIGN })));
		if (r.state === "downed") { p.classList.add("hdown"); p.append(el("span", { class: "st", text: t("downedTag") })); ov.append(p); continue; }
		const hp = Number(r.health) || 0;
		p.classList.add(hp >= 4 ? "hok" : hp >= 2 ? "hwarn" : "hbad");
		p.append(el("span", { class: "crans" }, [1, 2, 3, 4, 5].map((i) => el("i", { class: i <= hp ? "on" : "" }))));
		ov.append(p);
	}
	return el("div", { class: "prev" }, el("div", { class: "lab", text: t("streamPreview") }),
		s.rows.length ? ov : el("div", { class: "lab", text: s.on ? t("streamPreviewEmpty") : t("streamOffShort") }));
}
/** Menu rapide de la pastille : ce qu'on touche pendant le live, rien d'autre. */
function quickStream(v) {
	const s = v.stream;
	if (!quickOpen || !s) return null;
	return [
		el("div", { class: "qhead" }, el("b", { text: t("streamTitle") }), toggle(s.on, s.on ? t("swOn") : t("swOff"), null, () => setStream({ on: !s.on }))),
		streamStatus(s),
		orow(t("streamDelay"), delayControl(s)),
		lookRows(s),
		overlayPreview(s),
		el("div", { class: "qfoot" }, el("button", { class: "linkbtn", text: t("streamAll"), onclick: () => openOptions("stream") }),
			el("button", { class: "small", text: t("close"), onclick: () => { quickOpen = false; render(last); } }))];
}
/**
 * Copie de l'adresse OBS : à part de celle du lien du groupe (secret). En cas d'échec, c'est l'adresse OBS qui est
 * sélectionnée pour une copie à la main, jamais le lien du groupe.
 */
function copyObsUrl(text) {
	const done = (ok) => {
		streamCopied = { ok, at: Date.now() };
		render(last);
		if (!ok) {
			const c = document.querySelector(".opts code.obs-url");
			if (c) getSelection().selectAllChildren(c);
		}
	};
	let ok = false;
	const ta = el("textarea", { class: "offscreen", readonly: true, "aria-hidden": true });
	ta.value = text;
	document.body.append(ta);
	ta.select();
	try { ok = document.execCommand("copy"); } catch { ok = false; }
	ta.remove();
	if (ok) return done(true);
	if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
	else done(false);
}
/** Rubrique « Mon stream » : adresse OBS d'abord, puis retard, apparence, aperçu ; le port dans « Avancé ». */
function streamSection(s) {
	const url = `http://127.0.0.1:${s.port}/`; // fixe : style, fond et taille passent par le plugin, OBS n'a rien à refaire
	const port = el("input", { type: "number", class: "num", min: 1024, max: 65535, value: s.port, "aria-label": t("streamPort") });
	return [secHead(t("secStream"), t("secStreamSub")),
		toggle(s.on, t("streamTitle"), s.on ? t("streamOnSub") : t("swOff"), () => setStream({ on: !s.on })),
		streamStatus(s),
		el("div", { class: "obs" },
			el("div", { class: "url" }, el("code", { class: "obs-url", text: url }), el("button", { class: "small pri", text: t("streamCopy"), onclick: () => copyObsUrl(url) })),
			streamCopied && Date.now() - streamCopied.at < 4000 ? el("span", { class: (streamCopied.ok ? "ok" : "bad") + " small", role: "status", text: streamCopied.ok ? t("streamCopied") : t("streamCopyFail") }) : null,
			el("ol", {}, t("streamSteps", Math.round(3 * s.scale), Math.round(8.5 * s.scale)).map((x) => el("li", { text: x })))),
		orow(t("streamDelay"), delayControl(s)),
		el("p", { class: "help", text: t("streamFillHelp") }),
		lookRows(s),
		gameSection(s),
		overlayPreview(s),
		el("details", { class: "adv", open: streamAdvOpen, ontoggle: (e) => (streamAdvOpen = e.target.open) }, el("summary", { text: t("streamAdvanced") }),
			orow(t("streamPort"), el("span", { class: "muted", text: "127.0.0.1:" }), port, el("button", { class: "small", text: t("streamApply"), onclick: () => setStream({ port: Number(port.value) }) })),
			el("p", { class: "help", text: t("streamPortHelp") }))];
}

// ---------- mises à jour (comme dans l'appli) ----------
/** Version installée, dernière annoncée par le relais, empreinte du zip ; vérifier maintenant ; vérification quotidienne. */
function updatesSection(u) {
	const main = u.status === "available" ? t("updAvailable", u.latest)
		: u.status === "up_to_date" ? t("updUpToDate")
		: u.status === "no_relay" ? t("updNoRelay")
		: u.status === "error" ? t("updError") : t("updUnknown");
	return [secHead(t("secUpdates")),
		el("div", { class: "update " + (u.status === "available" ? "new" : u.status === "up_to_date" ? "ok" : "") },
			el("span", { class: "muted small", text: t("updCurrent", u.current) }),
			el("span", { class: "upd-main", text: main }),
			u.status === "available" ? [el("span", { class: "small", text: t("updHow") }),
				u.sha256 ? el("code", { class: "sha", text: t("updSha") + u.sha256 }) : null] : null,
			u.checkedAt ? el("span", { class: "muted small", text: t("updChecked", new Date(u.checkedAt).toLocaleString(lang)) }) : null,
			el("div", {}, el("button", { class: "small", disabled: updateBusy, text: updateBusy ? t("updChecking") : t("updCheck"),
				onclick: async () => { updateBusy = true; render(last); try { await cmd("update_check"); } finally { updateBusy = false; render(last); } } })),
			toggle(u.auto, t("updAuto"), null, () => cmd("update_auto", { on: !u.auto })))];
}

function meBar(v) {
	const me = v.me;
	const down = isDowned(me);
	const paused = me.paused && !(me.health === 0 || down);
	const allyNick = (id) => (v.allies.find((a) => a.id === id) || {}).nick || t("anAlly");
	const sub = [me.role === null ? t("withoutRole") : roleName(me.role), v.isChef ? t("groupChef") : null].filter(Boolean).join(" · ");
	const enRoute = (list) => (list.length ? el("span", { class: "ok", text: t("onTheWay", list.join(", ")) }) : el("span", { class: "muted", text: t("nobodyOnTheWay") }));
	// Toutes les actions à droite, dans une colonne : d'abord les deux emplacements fixes
	// (médecin, renfort) qui ne bougent jamais, transformés sur place quand ma demande est en cours ; puis mes tâches
	// (j'aide un allié) ; puis le message de clôture. Un seul bouton plein par ligne : le geste qui clôt.
	const slot = (kind) => {
		const med = kind === "medic";
		const req = med ? me.medicReq : me.backupReq;
		const resp = med ? me.medicResponders : me.backupResponders;
		if (!req) return el("button", { class: med ? "med" : "rf", title: t(med ? "callMedic" : "askBackup"), onclick: () => cmd(med ? "request_medic" : "request_backup") }, med ? kitIcon() : null, t(med ? "medicShort" : "backupShort"));
		return el("div", { class: "slot " + (med ? "med" : "rf") },
			el("span", { class: "slot-k" }, med ? kitIcon() : null, t(med ? "medicAsked" : "backupAsked")), enRoute(resp), closeOwn(kind, resp));
	};
	const task = (kind, allyId) => el("div", { class: "task " + (kind === "medic" ? "med" : "rf") },
		el("span", { class: "task-k" }, kind === "medic" ? kitIcon() : null, t(kind === "medic" ? "goingToSee" : "goingToHelp", allyNick(allyId))),
		arrivedButton(kind, allyId, false),
		el("button", { text: t(kind === "medic" ? "notGoing" : "notComing"), onclick: () => cmd("unanswer", { kind }) }));
	const actions = paused
		? [el("button", { class: "pri big", text: t("resume"), onclick: () => cmd("resume") })]
		: [el("div", { class: "slots" }, slot("medic"), slot("backup")),
			me.answeringMedic ? task("medic", me.answeringMedic) : null,
			me.answeringBackup ? task("backup", me.answeringBackup) : null,
			me.closedBy ? el("div", { class: "task ok", role: "status", text: t(me.closedBy.kind === "medic" ? "closedMedic" : "closedBackup", me.closedBy.nick || t("anAlly")) }) : null];
	return el("section", { class: "me sticky" + (down ? " down" : "") + (paused ? " paused" : ""), "aria-label": t("whatIShare") },
		el("div", { class: "who" },
			el("span", { class: "name" }, el("span", { text: me.nick }), down ? el("span", { class: "state bad", text: t("downedTag") }) : paused ? el("span", { class: "state accent", text: t("pausedTag") }) : null),
			el("span", { class: "sub" }, paused ? t("notShared") : sub, " · ", el("span", { class: "fp", text: me.fingerprint || "" }))),
		el("div", { class: "vitals" },
			ring(me, false),
			el("div", { class: "tile" }, el("div", { class: "k", text: t("posture") }), el("div", { class: "v" + (down ? " bad" : paused ? " muted" : ""), text: paused ? "—" : me.locomotion ? locoName(me.locomotion) : "—" })),
			paused ? null : el("span", { class: "muted small", text: t("sharedEvery3s") })),
		el("div", { class: "actions" }, actions));
}

/** « Soigné » / « Je suis là » : je suis sur place, la demande est close pour tout le groupe. */
function arrivedButton(kind, allyId, compact = true) {
	return el("button", { class: "pri" + (compact ? " small" : ""), text: t(kind === "medic" ? "healed" : "imHere"), title: t(kind === "medic" ? "healedTitle" : "imHereTitle"), onclick: () => cmd("arrived", { kind, ally: allyId }) });
}

/** Ma propre demande : « Terminé » dès que quelqu'un est en route, sinon « Annuler ». Les deux la retirent. */
function closeOwn(kind, responders) {
	const cancel = kind === "medic" ? "cancel_medic" : "cancel_backup";
	return responders.length
		? el("button", { class: "pri", text: t("jobDone"), title: t("jobDoneTitle"), onclick: () => cmd(cancel) })
		: el("button", { text: t("cancelShort"), title: t(kind === "medic" ? "cancelMedic" : "cancelBackup"), onclick: () => cmd(cancel) });
}

// ---------- demandes et alliés ----------
function requestsSection(v) {
	const medic = v.allies.filter((a) => a.medic);
	const backup = v.allies.filter((a) => a.backup);
	if (!medic.length && !backup.length) return null;
	const who = (a) => el("b", { text: a.nick || a.fingerprint });
	const enRoute = (r) => (r.length ? el("span", { class: "ok", text: "✓ " + t("onTheWay", r.join(", ")) }) : el("span", { class: "muted", text: t("nobodyOnTheWay") }));
	return el("section", { class: "sec" }, el("h2", { text: t("alliesRequests") }),
		// Une ligne courte : trousse · pseudo · durée · qui vient · bouton (le titre de la section dit déjà « demandes »).
		medic.map((a) => el("div", { class: "req med", title: t("medicRequest") }, el("span", { class: "rk" }, kitIcon()), who(a), el("span", { class: "muted", text: mmss(a.medic.sinceMs) }), enRoute(a.medic.responders),
			v.me.answeringMedic === a.id ? [arrivedButton("medic", a.id), el("button", { class: "small", text: t("notGoing"), onclick: () => cmd("unanswer", { kind: "medic" }) })] : el("button", { class: "med small", text: t("imGoing"), onclick: () => cmd("answer", { kind: "medic", ally: a.id }) }))),
		// Même forme que le médecin ; le lieu ne passe jamais par WingPulse, il se dit en vocal.
		backup.map((a) => el("div", { class: "req rf", title: t("backupRequest") }, el("span", { class: "bkflag", text: "⚑" }), who(a), el("span", { class: "muted", text: mmss(a.backup.sinceMs) + " · " + t("voiceWhere") }), enRoute(a.backup.responders),
			v.me.answeringBackup === a.id ? [arrivedButton("backup", a.id), el("button", { class: "small", text: t("notComing"), onclick: () => cmd("unanswer", { kind: "backup" }) })] : el("button", { class: "rf small", text: t("imComing"), onclick: () => cmd("answer", { kind: "backup", ally: a.id }) }))));
}

// ---------- ordre des cartes : glisser-déposer ----------
/** Ordre perso d'abord, puis les autres dans l'ordre d'arrivée ; un identifiant parti est simplement ignoré. */
function arrange(allies, order) {
	const rank = new Map(order.map((id, i) => [id, i]));
	return allies.map((a, i) => [a, rank.has(a.id) ? rank.get(a.id) : order.length + i]).sort((x, y) => x[1] - y[1]).map((x) => x[0]);
}
/** Liste après avoir lâché `drag` avant (ou après) `target`. */
function moveId(ids, drag, target, after) {
	if (drag === target) return ids.slice();
	const out = ids.filter((id) => id !== drag);
	const i = out.indexOf(target);
	if (i < 0) return ids.slice();
	out.splice(after ? i + 1 : i, 0, drag);
	return out;
}
/** Carte en cours de glisser : pas de redessin tant qu'elle n'est pas lâchée (la carte serait remplacée sous la souris). */
let dragId = null;
const dropMark = (node, after) => {
	for (const n of document.querySelectorAll(".dropbefore, .dropafter")) if (n !== node) n.classList.remove("dropbefore", "dropafter");
	node.classList.toggle("dropbefore", !after);
	node.classList.toggle("dropafter", after);
};
const dropSide = (e) => { const r = e.currentTarget.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
/** Lâché sur une carte (avant ou après) ou dans une escouade : nouvel ordre ; le chef change aussi l'escouade. */
function dropOn(v, targetId, after, squad) {
	const drag = dragId;
	dragId = null;
	if (!drag) return;
	const ids = arrange(v.allies, v.order || []).map((a) => a.id);
	const next = targetId ? moveId(ids, drag, targetId, after) : [...ids.filter((id) => id !== drag), drag];
	const a = v.allies.find((x) => x.id === drag);
	if (v.isChef && squad !== undefined && a && (a.squadWanted ?? a.squad) !== squad) {
		a.squadWanted = squad; // à l'écran tout de suite ; le plugin l'annonce au joueur
		cmd("assign", { ally: drag, squad });
	}
	last.order = next; // tout de suite à l'écran, sans attendre la vue suivante
	cmd("order", { ids: next.join(",") });
	render(last);
}
/** `squad` : escouade de la section où la carte est affichée (`undefined` sans escouades). */
const dragProps = (v, a, squad) => ({
	draggable: "true",
	ondragstart: (e) => { dragId = a.id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", a.id); e.currentTarget.classList.add("dragging"); },
	ondragend: () => { if (dragId) { dragId = null; render(last); } },
	ondragover: (e) => { if (!dragId) return; e.preventDefault(); e.stopPropagation(); dropMark(e.currentTarget, dropSide(e)); },
	ondragleave: (e) => e.currentTarget.classList.remove("dropbefore", "dropafter"),
	ondrop: (e) => { e.preventDefault(); e.stopPropagation(); dropOn(v, a.id, dropSide(e), squad); },
});

function allyCard(a, v, squad) {
	const isChef = v.isChef;
	const nodata = a.ageMs > 30000;
	const cls = ["card", a.nonConforme ? "bad" : sev(a), a.ageMs > 6000 ? "stale" : "", nodata ? "nodata" : ""].join(" ");
	const body = a.nonConforme
		? el("div", { class: "bad", text: t("nonCompliant") })
		: nodata ? el("div", { class: "muted", text: t("noData") })
		: el("div", { class: "tags" },
			a.locomotion && !isDowned(a) ? el("span", { class: "tag", text: locoName(a.locomotion) }) : null,
			a.paused && (a.health === 0 || isDowned(a)) ? el("span", { class: "tag", text: t("ringPause") }) : null,
			a.role !== null ? el("span", { class: "tag", text: roleName(a.role) }) : null,
			null);
	return el("div", { class: cls, title: t("dragHint"), ...dragProps(v, a, squad) },
		el("div", { class: "cardtop" }, a.nonConforme || nodata ? null : ring(a, true), el("div", { class: "nick", text: a.nick || "—" }),
			a.medic ? el("span", { class: "medflag", title: t("medicRequest"), "aria-label": t("medicRequest") }, kitIcon()) : null,
			a.backup ? el("span", { class: "bkflag", title: t("backupRequest"), "aria-label": t("backupRequest"), text: "⚑" }) : null),
		body,
		el("div", { class: "fp" }, (a.ageMs > 6000 ? "⚠ " : "") + t("ago", Math.floor(a.ageMs / 1000)) + a.fingerprint,
			isChef && a.squadWanted !== null && a.squadWanted !== a.squad ? el("span", { class: "muted small", text: " \u00b7 " + t("squadPending") }) : null),
		isChef ? allyMenu(a, v) : null);
}

/** Chef : ranger et exclure, dans un menu « ⋯ » par carte. */
let menuFor = null;
function allyMenu(a, v) {
	const open = menuFor === a.id;
	return el("div", { class: "cardmenu" },
		el("button", { class: "small icon", "aria-expanded": open, "aria-label": t("manage", a.nick || a.fingerprint), text: "\u22ef", onclick: () => { menuFor = open ? null : a.id; render(last); } }),
		open ? el("div", { class: "pop" },
			v.squads.length ? field(t("squadPick"), squadSelect(v, a.id, a.squadWanted ?? a.squad)) : null,
			confirmButton("x" + a.id, { class: "small", text: t("exclude"), title: t("excludeTitle") }, t("confirmExclude", a.nick || a.fingerprint), () => { menuFor = null; cmd("exclude", { ally: a.id }); })) : null);
}

/**
 * Bouton à confirmer : le 1er clic l'arme 5 s (texte rouge), le 2e lance l'action. Marche aussi
 * sans redessin (accueil) : le bouton se met à jour lui-même.
 */
let confirming = null;
function confirmButton(key, props, armedText, action) {
	const isArmed = () => confirming && confirming.key === key && Date.now() < confirming.until;
	const base = props.class || "";
	// Le libellé accessible suit le texte affiché (sinon un lecteur d'écran annonce encore « Supprimer… » une fois armé).
	const label = (armed) => { if (props["aria-label"]) b.setAttribute("aria-label", armed ? armedText : props["aria-label"]); };
	const b = el("button", { ...props, class: base + (isArmed() ? " danger" : ""), text: isArmed() ? armedText : props.text, onclick: () => {
		if (isArmed()) { confirming = null; action(); return; }
		confirming = { key, until: Date.now() + 5000 };
		b.textContent = armedText;
		b.className = base + " danger";
		label(true);
		setTimeout(() => {
			if (confirming && confirming.key === key && Date.now() >= confirming.until) confirming = null;
			if (!isArmed()) { b.textContent = props.text; b.className = base; label(false); }
		}, 5050);
	} });
	label(isArmed());
	return b;
}

/** ✓ discret après un enregistrement automatique, 2 s. */
const flashes = {};
const flashOn = (key) => (flashes[key] || 0) > Date.now();
function flashMark(key) {
	const m = el("span", { class: "saved", role: "status", text: flashOn(key) ? "\u2713" : "" });
	if (flashOn(key)) setTimeout(() => (m.textContent = ""), flashes[key] - Date.now() + 50);
	return m;
}
function flash(key, mark) {
	flashes[key] = Date.now() + 2000;
	if (mark) { mark.textContent = "\u2713"; setTimeout(() => { if (!flashOn(key)) mark.textContent = ""; }, 2050); }
}
/** Le ✓ est posé avant la commande (le bloc redessiné entre-temps l'affiche déjà) ; retiré si elle échoue. */
const unflash = (key, mark) => { delete flashes[key]; if (mark) mark.textContent = ""; };
// ---------- orga et escouades (brouillon 5) ----------
const GROUP_KINDS_UI = ["group", "raid", "squadron"];
const GROUP_NAME_RE = /^[A-Za-z0-9_-]{0,12}$/;
const ORG_RE = /^[A-Za-z0-9_-]{1,12}$/;
/** « Raid Phoenix-2 », « Escadron 3 » (sans nom), « Escouade 4 » (nom pas encore reçu du chef). */
function squadLabel(v, i) {
	const q = v.squads.find((x) => x.index === i);
	return q ? t("groupKinds")[q.kind] + " " + (q.name || i) : t("squadN", i);
}

/** Saisies en cours (orga, escouades) : gardées d'un redessin à l'autre jusqu'à « Enregistrer ». */
const drafts = {};
const blurActive = () => document.activeElement && document.activeElement.blur && document.activeElement.blur();

/** Chef : nom de l'organisation / groupe, enregistré en sortant du champ (✓). */
function orgForm(v) {
	const mark = flashMark("org");
	const name = el("input", { class: "groupedit", maxlength: 12, value: drafts.org ?? (v.org || ""), autocomplete: "off", spellcheck: "false", oninput: () => (drafts.org = name.value) });
	name.addEventListener("change", async () => {
		if (!ORG_RE.test(name.value)) { error = t("orgNeeded"); return render(last); }
		flash("org", mark);
		await cmd("org", { name: name.value });
		if (!error) delete drafts.org;
		else unflash("org", mark);
	});
	name.addEventListener("keydown", (e) => { if (e.key === "Enter") name.blur(); });
	return el("div", { class: "row" }, field(t("orgLabel"), name), mark);
}
/** Dernier enregistrement d'escouade en cours (un modèle enregistré juste après l'attend). */
let squadSaving = Promise.resolve();
/** Une escouade (type + nom court) : enregistrée dès qu'on change le type ou qu'on sort du nom (✓), ✕ en deux clics. */
function squadRow(v, q, prep) {
	const key = (prep ? "p" : "s") + q.index;
	const g = drafts[key] || { kind: q.kind, name: q.name };
	const type = el("select", { class: "groupedit", "aria-label": t("squadTypeOf", q.index) },
		GROUP_KINDS_UI.map((k) => el("option", { value: k, text: t("groupKinds")[k], selected: g.kind === k })));
	const name = el("input", { class: "groupedit", maxlength: 12, value: g.name, placeholder: t("groupNamePh"), "aria-label": t("squadNameOf", q.index), pattern: "[A-Za-z0-9_-]{0,12}", autocomplete: "off", spellcheck: "false",
		oninput: () => (drafts[key] = { kind: type.value, name: name.value }) });
	const mark = flashMark(key);
	const save = async () => {
		if (!GROUP_NAME_RE.test(name.value)) {
			name.setAttribute("aria-invalid", "true");
			if (prep && prepErrBox) prepErrBox.textContent = t("groupNameBad"); else { error = t("groupNameBad"); render(last); }
			return;
		}
		name.removeAttribute("aria-invalid");
		flash(key, mark);
		const sent = cmdTo(prep ? prepErrBox : null, "squad", { index: q.index, type: type.value, name: name.value });
		squadSaving = sent;
		const ok = await sent;
		if (ok) delete drafts[key];
		else unflash(key, mark);
	};
	type.addEventListener("change", () => { type.blur(); save(); });
	name.addEventListener("change", save);
	name.addEventListener("keydown", (e) => { if (e.key === "Enter") name.blur(); });
	const count = v.allies.filter((a) => (a.squadWanted ?? a.squad) === q.index).length + (v.me.squad === q.index ? 1 : 0);
	return el("div", { class: "squadrow" }, el("span", { class: "tag", text: String(q.index) }), type, name, mark,
		confirmButton("del" + key, { class: "small icon", text: "\u2715", "aria-label": t("squadDeleteOf", q.index), title: t("squadDeleteOf", q.index) }, t("confirmDeleteShort"),
			() => { delete drafts[key]; cmdTo(prep ? prepErrBox : null, "squad", { index: q.index, type: "none" }); }),
		prep ? null : el("span", { class: "muted small", text: "\u{1F465} " + count }));
}
/** Liste des escouades pour ranger un joueur (chef seulement). */
function squadSelect(v, allyId, current) {
	const s = el("select", { class: "groupedit", "aria-label": t("squadPick"), onchange: () => { s.blur(); cmd("assign", { ally: allyId, squad: Number(s.value) }); } },
		el("option", { value: 0, text: t("squadNone"), selected: current === 0 }),
		v.squads.map((q) => el("option", { value: q.index, text: squadLabel(v, q.index), selected: current === q.index })));
	return s;
}

/** Escouades du groupe en cours (gestion du chef). */
function squadsForm(v) {
	const list = v.squads;
	const free = [1, 2, 3, 4, 5, 6].find((i) => !list.some((q) => q.index === i));
	return el("div", { class: "squads" }, el("h3", {}, t("squadsTitle"), el("span", { class: "muted", text: " " + list.length + "/6" })),
		list.map((q) => squadRow(v, q, false)),
		free ? el("button", { class: "small", text: t("squadAdd"), onclick: () => cmd("squad", { index: free, type: "squadron", name: "" }) }) : null,
		v.squads.length && v.me.id ? el("div", { class: "assign" }, field(t("mySquadLabel"), squadSelect(v, v.me.id, v.me.squad))) : null);
}
/** Alliés rangés par escouade : la mienne d'abord, puis les autres, puis ceux sans escouade. */
function allySections(v, allies) {
	const grid = (list, squad, filler) => el("div", {
		class: "grid" + (filler ? " emptygrid" : ""),
		ondragover: (e) => { if (dragId) { e.preventDefault(); e.currentTarget.classList.add("dropzone"); } },
		ondragleave: (e) => e.currentTarget.classList.remove("dropzone"),
		ondrop: (e) => { e.preventDefault(); dropOn(v, null, true, squad); },
	}, list.map((a) => allyCard(a, v, squad)), filler);
	// Chef : la carte va tout de suite dans l'escouade demandée (« envoi… » jusqu'à l'accusé du joueur, ~20 s).
	const sq = (a) => (v.isChef && a.squadWanted !== null && a.squadWanted !== undefined ? a.squadWanted : a.squad);
	if (!v.squads.length && !allies.some((a) => sq(a))) return [el("section", { class: "sec" }, el("h2", { text: t("myGroup", allies.length) }), grid(allies))];
	// Chef : toutes les escouades, même vides, pour pouvoir y déposer un joueur ; les autres : celles qui ont du monde.
	const idx = [...new Set([...(v.isChef ? v.squads.map((q) => q.index) : []), ...allies.map(sq).filter((i) => i > 0)])]
		.sort((x, y) => (x === v.me.squad ? -1 : y === v.me.squad ? 1 : x - y));
	const empty = () => el("p", { class: "muted small dropempty", text: t("dropHere") });
	const out = idx.map((i) => {
		const list = allies.filter((a) => sq(a) === i);
		return el("section", { class: "sec" + (i === v.me.squad ? " mysquad" : "") }, el("h2", { text: t("squadHead", (i === v.me.squad ? "\u2605 " : "") + squadLabel(v, i), list.length) }), list.length ? grid(list, i) : grid([], i, empty()));
	});
	const none = allies.filter((a) => !sq(a));
	if (none.length || v.isChef) out.push(el("section", { class: "sec" }, el("h2", { text: t("squadHead", t("squadNone"), none.length) }), none.length ? grid(none, 0) : grid([], 0, empty())));
	return out;
}

// ---------- copie du lien ----------
// Le cadre isolé de l'appli n'a pas le droit au presse-papiers asynchrone (et en http:// sur le réseau local,
// `navigator.clipboard` n'existe pas) : copie classique d'abord, dans le geste du clic, puis l'API si elle répond.
// En cas d'échec, le lien s'affiche sélectionné dans un champ à copier à la main.
let copyState = "";
let copyAt = 0;
const COPY_OK_MS = 4000, COPY_FAIL_MS = 60_000;

function copyLink(text) {
	let ok = false;
	const ta = el("textarea", { class: "offscreen", readonly: true, "aria-hidden": true });
	ta.value = text;
	document.body.append(ta);
	ta.select();
	try { ok = document.execCommand("copy"); } catch { ok = false; }
	ta.remove();
	const done = (good) => {
		copyState = good ? "ok" : "fail";
		copyAt = Date.now();
		render(last);
		if (!good) { const box = document.querySelector(".copybox"); if (box) { box.focus(); box.select(); } }
	};
	if (ok) return done(true);
	if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
	else done(false);
}

function copyFeedback(link) {
	const age = Date.now() - copyAt;
	if (copyState === "ok" && age < COPY_OK_MS) return el("span", { class: "copied", role: "status", text: t("linkCopied") });
	if (copyState === "fail" && age < COPY_FAIL_MS) {
		const box = el("input", { class: "wide copybox", readonly: true, value: link, "aria-label": t("copyLink"), onfocus: () => box.select() });
		return el("div", { class: "copyfail", role: "alert" }, el("p", { class: "small", text: t("copyFailed") }), box);
	}
	return null;
}

// ---------- gestion du chef : en bas, repliée (ouverte d'office si quelqu'un attend) ----------
/** Gestion du chef, repliée en bas : configuration seulement (la salle d'attente est en tête de page). */
function chefSection(v) {
	if (!v.isChef) return null;
	const d = el("details", { class: "sec chef", open: chefOpen, ontoggle: () => (chefOpen = d.open) },
		el("summary", {}, t("chefTitle", v.epoch)),
		el("div", { class: "link", text: showLink ? v.link : "wingpulse://" + v.host + "/#••••••••••••••••" }),
		el("button", { class: "pri small", text: t("copyLink"), onclick: () => copyLink(v.link) }),
		el("button", { class: "small", "aria-pressed": showLink, text: showLink ? t("hide") : t("show"), onclick: () => { showLink = !showLink; render(last); } }),
		copyFeedback(v.link),
		el("p", { class: "muted small", text: t("linkWarning") }),
		el("div", { class: "field" }, el("label", { text: t("backupTtl") }), el("div", { class: "row" }, TTL.map((m) => el("button", { class: "small", "aria-pressed": v.backupTtlMin === m, text: m + " min", onclick: () => cmd("backup_ttl", { min: m }) })))),
		orgForm(v),
		squadsForm(v));
	return d;
}

/** Salle d'attente (chef) : en tête de page dès que quelqu'un attend, empreinte en gros. */
function waitingRoom(v) {
	if (!v.isChef || !v.pending.length) return null;
	return el("section", { class: "sec urgent" }, el("h2", { text: t("waitingRoomN", v.pending.length) }),
		v.pending.map((p) => el("div", { class: "wait" },
			el("b", { class: "wnick", text: p.nick }), el("span", { class: "fpbig", text: p.fingerprint }),
			el("span", { class: "muted small", text: (p.role === null ? t("noRoleLower") : roleName(p.role)) + t("waitingSince", mmss(p.waitingMs)) }),
			p.dupNick ? el("span", { class: "tag bad", text: t("dupNick") }) : null,
			el("span", { class: "spacer" }),
			el("button", { class: "pri small", text: t("accept"), onclick: () => cmd("admit", { pub: p.id }) }),
			el("button", { class: "small", text: t("refuse"), onclick: () => cmd("refuse", { pub: p.id }) }))));
}
// ---------- preuve du chiffrement ----------

const hexBytes = (h) => (h.match(/../g) || []).join(" ");

function proofPanel(v) {
	const p = v.proof;
	const fps = [el("span", { class: "fpchip" }, t("you") + v.me.nick + " ", el("b", { text: v.me.fingerprint || "" }))]
		.concat(v.allies.map((a) => el("span", { class: "fpchip" }, (a.nick || "?") + " ", el("b", { text: a.fingerprint }))));
	const code = el("section", { class: "sec proof" },
		el("h2", {}, el("span", { class: "step", text: "1" }), t("codeTitle")),
		el("p", { class: "muted", text: t("codeText") }),
		el("div", { class: "codeline" },
			el("span", { class: "code", text: p.code || t("computing") }),
			el("span", { class: "muted", text: t("codeEpoch", v.epoch) })),
		el("div", { class: "fps" }, fps, el("span", { class: "muted small", text: t("fingerprints") })));

	let frame = el("p", { class: "muted", text: t("firstFrame") });
	if (p.frame && p.sent) {
		const changed = p.frame !== lastFrameHex;
		lastFrameHex = p.frame;
		const f = changed ? " flash" : "";
		const s = p.sent;
		const row = (k, val) => el("div", {}, el("span", { text: k }), el("span", { text: val }));
		frame = el("div", { class: "flow" },
			el("div", { class: "mine" },
				el("div", { class: "muted small", text: t("whatYouSend") }),
				row(t("health"), s.health === null ? t("notSharedLower") : s.health + "/5"),
				row(t("posture"), s.locomotion ? locoName(s.locomotion) : t("notSharedLower")),
				row(t("role"), s.role === null ? t("none") : roleName(s.role)),
				row(t("nick2"), s.nick),
				row(t("request"), s.medic ? t("reqMedic") : s.backup ? t("reqBackup") : t("reqNone")),
				s.paused ? row(t("sharing"), t("paused")) : null),
			el("div", { class: "arrow", text: "➜" }),
			el("div", {},
				el("div", { class: "muted small", text: t("relayReceives") }),
				el("div", { class: "hex" },
					el("span", { class: "c", text: hexBytes(p.frame.slice(0, 88)) + " " }),
					el("span", { class: "s" + f, text: hexBytes(p.frame.slice(88, 272)) + " " }),
					el("span", { class: "g" + f, text: hexBytes(p.frame.slice(272)) })),
				el("div", { class: "legend" },
					el("span", {}, el("i", { class: "c" }), t("legendClear")),
					el("span", {}, el("i", { class: "s" }), t("legendSealed")),
					el("span", {}, el("i", { class: "g" }), t("legendSig"))),
				el("p", { class: "muted small", text: t("frameNote") })));
	}
	const table = el("details", { ontoggle: (e) => (proofTableOpen = e.target.open) },
		el("summary", { text: t("seesTitle") }),
		el("table", {},
			el("tr", {}, el("th", { text: t("sees") }), el("th", { text: t("doesNotSee") })),
			t("seesRows").map(([a, b]) => el("tr", {}, el("td", { text: a }), el("td", { text: b })))),
		el("p", { class: "muted small", text: t("seesNote") }));
	if (proofTableOpen) table.open = true;
	const live = el("section", { class: "sec proof" }, el("h2", {}, el("span", { class: "step", text: "2" }), t("liveTitle")), frame, table);

	const self = el("section", { class: "sec proof" },
		el("h2", {}, el("span", { class: "step", text: "3" }), t("selfTitle")),
		el("p", { class: "muted", text: t("selfText") }));
	return el("div", {}, code, live, self);
}

function groupView(v) {
	// Ordre perso (glisser-déposer), sinon l'ordre d'arrivée : les cartes ne sautent plus ; les urgences sont dans
	// « Demandes des alliés » en haut et dans la couleur de la carte.
	const allies = arrange(v.allies, v.order || []);
	return el("div", {},
		waitingRoom(v),
		v.status === "membre" ? meBar(v) : null,
		v.status === "membre" && showProof ? proofPanel(v) : null,
		v.status === "attente" ? el("section", { class: "sec" }, el("h2", { text: t("waitChef") }), el("p", {}, t("yourFp"), el("b", { class: "fp", text: v.me.fingerprint || "" }), t("giveFp"))) : null,
		v.status === "exclu" || v.status === "refuse" ? el("section", { class: "sec" }, el("p", { text: v.status === "exclu" ? exclusionText(v) : t("relayRefused") }), el("button", { text: t("backHome"), onclick: () => cmd("leave") })) : null,
		requestsSection(v),
		allies.length
			? allySections(v, allies)
			: v.status === "membre" ? el("section", { class: "sec" }, el("p", { class: "muted", text: t("alone") })) : null,
		chefSection(v),
		// Quitter le groupe : en bas de la page du groupe, plus dans les options (confirmation inchangée).
		v.status === "membre" ? el("div", { class: "leavebar" }, confirmButton("leave", { class: "small", text: t("leave") }, v.isChef ? t("confirmCloseGroup") : t("confirmLeave"), () => cmd("leave"))) : null);
}

let pointerDown = false;
let pointerDownAt = 0;
let renderPending = false;
document.addEventListener("pointerdown", () => { pointerDown = true; pointerDownAt = Date.now(); }, true);
const release = () => {
	pointerDown = false;
	// Après le `click` (qui suit le relâchement) : la commande part avant le redessin.
	if (renderPending) setTimeout(() => { renderPending = false; render(last); }, 0);
};
document.addEventListener("pointerup", release, true);
document.addEventListener("pointercancel", release, true);
window.addEventListener("blur", release); // relâché hors du cadre : on ne reste pas figé

let setupRendered = false;
/** Escouades préparées et modèles affichés à l'accueil (pour ne redessiner leur bloc que s'il a changé). */
let prepShown = "";
let orgShown = null;
const prepKey = (v) => JSON.stringify([v.prepared, v.templates, v.lastOrg]);

/** Texte d'export d'un modèle (même format que `plugin/src/templates.ts`, relu strictement à l'import). */
const templateText = (tp) => JSON.stringify({ wingpulse: "modele", v: 1, name: tp.name, org: tp.org, squads: tp.squads });

/**
 * « Partir d'un modèle » : choisir suffit ; l'orga et les escouades du modèle remplacent celles
 * préparées. La liste garde le modèle choisi. Si la préparation ne lui correspond plus (escouade changée), un bouton
 * « ↻ Recharger » le remet (rechoisir la même entrée d'une liste ne déclenche rien dans le navigateur).
 */
let chosenTpl = "";
let loadedNote = "";
const sameAsTpl = (v, tp) => JSON.stringify(v.prepared) === JSON.stringify(tp.squads) && (!tp.org || tp.org === v.lastOrg);
function tplPicker(v) {
	if (!v.templates.length) return el("div");
	if (chosenTpl && !v.templates.some((tp) => tp.name === chosenTpl)) chosenTpl = "";
	// Au lancement : le modèle qui correspond déjà à la préparation, s'il y en a un.
	if (!chosenTpl) chosenTpl = (v.templates.find((tp) => sameAsTpl(v, tp)) || {}).name || "";
	const current = v.templates.find((tp) => tp.name === chosenTpl);
	const pick = el("select", { class: "wide" },
		el("option", { value: "", text: t("tplPickNone"), selected: !chosenTpl }),
		v.templates.map((tp) => el("option", { value: tp.name, selected: tp.name === chosenTpl, text: tp.name + (tp.org ? " \u00b7 " + tp.org : "") + " \u00b7 " + t("tplSquads", tp.squads.length) })));
	const load = async (name) => {
		const tp = v.templates.find((x) => x.name === name);
		chosenTpl = name;
		squadsFoldOpen = !!(tp && tp.squads.length);
		loadedNote = tp ? t("tplLoaded", tp.name, tp.squads.length) : ""; // avant la commande : le bloc redessiné l'affiche
		if (!(await cmdTo(prepErrBox, "tpl_use", { name }))) loadedNote = "";
		const n = document.querySelector("#tplbox .help");
		if (n) n.textContent = loadedNote;
		const d = document.querySelector("#prepbox details.fold");
		if (d && squadsFoldOpen) d.open = true;
	};
	pick.addEventListener("change", () => {
		pick.blur();
		if (!pick.value) { chosenTpl = ""; loadedNote = ""; return; }
		load(pick.value);
	});
	const changed = current && !sameAsTpl(v, current);
	const row = el("div", { class: "row" }, pick,
		changed ? el("button", { class: "small", title: t("tplReloadTitle", current.name), text: t("tplReload"), onclick: () => load(current.name) }) : null);
	const note = el("span", { class: "help " + (changed ? "muted" : "ok"), role: "status", text: changed ? t("tplChanged") : loadedNote });
	return el("div", { class: "field" }, el("label", { text: t("tplPick") }), row, note);
}

/** Escouades préparées et gestion des modèles, repliées. */
let squadsFoldOpen = null;
let tplFoldOpen = false;
function prepFolds(v) {
	if (squadsFoldOpen === null) squadsFoldOpen = v.prepared.length > 0;
	const list = v.prepared;
	const free = [1, 2, 3, 4, 5, 6].find((i) => !list.some((q) => q.index === i));
	const sq = el("details", { class: "fold", open: squadsFoldOpen, ontoggle: () => (squadsFoldOpen = sq.open) },
		el("summary", {}, t("squadsFold"), el("span", { class: "muted", text: " " + list.length + "/6" })),
		list.map((q) => squadRow(v, q, true)),
		free ? el("button", { class: "small", onclick: () => { squadsFoldOpen = true; cmdTo(prepErrBox, "squad", { index: free, type: "squadron", name: "" }); } }, t("squadAdd")) : null);

	if (chosenTpl && !v.templates.some((tp) => tp.name === chosenTpl)) chosenTpl = "";
	if (!chosenTpl && v.templates.length) chosenTpl = v.templates[v.templates.length - 1].name;
	const which = el("select", { class: "groupedit", "aria-label": t("tplWhich"), onchange: () => { chosenTpl = which.value; which.blur(); } },
		v.templates.map((tp) => el("option", { value: tp.name, text: tp.name, selected: tp.name === chosenTpl })));
	const chosen = () => v.templates.find((tp) => tp.name === chosenTpl);
	const name = el("input", { class: "groupedit", maxlength: 20, placeholder: t("tplNamePh"), autocomplete: "off", spellcheck: "false" });
	const save = async () => {
		const orgIn = document.getElementById("orgin");
		const org = orgIn && ORG_RE.test(orgIn.value.trim()) ? orgIn.value.trim() : "";
		if (!/^[A-Za-z0-9_-][A-Za-z0-9 _-]{0,19}$/.test(name.value)) { prepErrBox.textContent = t("tplNameBad"); return; }
		const n = name.value;
		// Un nom d'escouade en cours de saisie part d'abord (sortie du champ), puis le modèle : il le contient.
		blurActive();
		await new Promise((r) => setTimeout(r, 0));
		await squadSaving;
		if (await cmdTo(prepErrBox, "tpl_save", { name: n, org })) chosenTpl = n;
	};
	name.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
	const out = el("div", { class: "tplout" });
	const exportIt = () => {
		const tp = chosen();
		if (!tp) { prepErrBox.textContent = t("tplChooseFirst"); return; }
		const ta = el("textarea", { class: "wide tpltext", readonly: true, rows: 3, "aria-label": t("tplExportChosen") });
		ta.value = templateText(tp);
		let ok = false;
		out.replaceChildren(ta, el("span", { class: "small muted", role: "status" }));
		ta.focus();
		ta.select();
		try { ok = document.execCommand("copy"); } catch { ok = false; }
		out.lastChild.textContent = ok ? t("tplCopied") : t("tplCopyHand");
	};
	const paste = el("textarea", { class: "wide tpltext groupedit", rows: 2, maxlength: 2000, placeholder: t("tplPastePh"), spellcheck: "false" });
	const tf = el("details", { class: "fold", open: tplFoldOpen, ontoggle: () => (tplFoldOpen = tf.open) },
		el("summary", { text: t("tplManage") }),
		el("div", { class: "field" }, el("label", { text: t("tplSaveLabel") }), el("div", { class: "row" }, name, el("button", { class: "small", text: t("tplSave"), onclick: save }))),
		v.templates.length ? el("div", { class: "row" }, which,
			el("button", { class: "small", text: t("tplExportChosen"), onclick: exportIt }),
			confirmButton("tpldel", { class: "small", text: t("tplDeleteChosen") }, t("confirmDelete"), () => {
				if (!chosen()) { prepErrBox.textContent = t("tplChooseFirst"); return; }
				cmdTo(prepErrBox, "tpl_delete", { name: chosenTpl });
			})) : null,
		el("div", { class: "field" }, el("label", { text: t("tplImportLabel") }),
			el("div", { class: "row" }, paste, el("button", { class: "small", text: t("tplImport"), onclick: () => { blurActive(); cmdTo(prepErrBox, "tpl_import", { text: paste.value }); } }))),
		out,
		el("p", { class: "muted small", text: t("tplHint") }));
	return el("div", {}, sq, tf);
}let setupLang = "";
function render(v) {
	if (!v) return;
	// Bouton enfoncé : pas de redessin avant le relâchement, sinon le bouton est remplacé entre l'appui et le
	// relâchement et le clic est perdu (« Je suis là » qui ne marche pas une fois sur deux).
	if (pointerDown && Date.now() - pointerDownAt < 3000) return void (renderPending = true);
	// Glisser en cours : le navigateur annule le pointeur au départ du glisser, ce garde-ci tient jusqu'au lâcher.
	if (dragId) return void (renderPending = true);
	// Liste du rôle ouverte ou lien à copier sélectionné : pas de redessin, sinon la liste se refermerait sous le doigt
	// et la sélection serait perdue.
	if (document.activeElement && document.activeElement.closest && document.activeElement.closest(".opts select, .copybox, .groupedit, .opts input[type=number]")) return;
	applyDisplay(v);
	const app = document.getElementById("app");
	const label = t("status")[v.status] || v.status;
	const cls = STATUS_CLS[v.status] || "";
	const org = v.status === "membre" && v.org ? el("span", { class: "org", text: " \u2014 " + v.org }) : null;
	const top = el("div", { class: "top" }, el("h1", { class: "brand" }, el("img", { src: "logo.svg", alt: "", width: "28", height: "28" }), "WingPulse", org), el("span", { class: "chip " + cls, text: label }));
	// « Appli : connectée » seulement quand il y a un souci.
	if (v.app !== "connecte") top.append(el("span", { class: "chip " + (v.app === "inconnu" ? "" : "bad"), text: t("app")[v.app] || t("app").inconnu }));
	if (v.status === "membre" && v.me.squad) top.append(el("span", { class: "chip group", title: t("mySquad") + squadLabel(v, v.me.squad), text: "\u2605 " + squadLabel(v, v.me.squad) }));
	if (v.status === "membre") top.append(el("button", { class: "chip lock", "aria-pressed": showProof, title: t("lock", v.epoch) + " \u00b7 " + t("lockTitle"), text: t("lockShort", v.epoch), onclick: () => { showProof = !showProof; render(last); } }));
	if (v.update && v.update.status === "available") top.append(el("button", { class: "chip upd", title: t("updBadgeTip", v.update.latest), text: t("updBadge", v.update.latest), onclick: () => openOptions("updates") }));
	// Pastille et ⚙ toujours à droite, même quand la barre passe sur deux lignes (fenêtre étroite).
	top.append(el("div", { class: "topright" }, streamPill(v),
		el("button", { class: "gear", "aria-label": t("options"), title: t("options"), "aria-expanded": optOpen, onclick: () => (optOpen ? closeOptions() : openOptions()) }, "\u2699", el("span", { class: "lbl", text: t("options") }))));
	// Panneau d'options et menu rapide : couche à part, hors de #app (voir syncLayers).
	syncLayers(v);
	// Erreur de la dernière commande, et bandeau si la liaison avec le plugin est perdue (la page garde le dernier état).
	const lost = failures >= LINK_ALERT_AFTER ? el("div", { class: "linklost" }, el("b", { text: t("unreachable", linkProblem === "network" ? "" : linkProblem) }), linkHelp()) : null;
	const err = el("div", { class: "err", role: "alert" }, error, lost);
	if (v.status === "hors_groupe") {
		// Formulaire : redessiné seulement à l'arrivée sur l'accueil, pour ne pas effacer la saisie.
		if (!setupRendered || setupLang !== lang) app.replaceChildren(top, err, setupView(v));
		else {
			app.firstChild.replaceWith(top);
			app.children[1].replaceWith(err);
			const now = prepKey(v);
			// Pas de redessin pendant une saisie dans ces blocs (champ, liste, texte) ; un bouton cliqué garde le focus, il ne bloque pas.
			const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName) &&
				!!document.activeElement.closest("#tplbox, #prepbox");
			const tb = document.getElementById("tplbox"), pb = document.getElementById("prepbox");
			if (tb && pb && now !== prepShown && !typing) { tb.replaceChildren(tplPicker(v)); pb.replaceChildren(prepFolds(v)); prepShown = now; }
			// Un modèle repris change l'orga proposée : le champ suit, sauf pendant une saisie.
			const orgIn = document.getElementById("orgin");
			if (orgIn && v.lastOrg !== orgShown && document.activeElement !== orgIn) { orgIn.value = v.lastOrg || ""; orgShown = v.lastOrg; }
		}
		setupRendered = true;
		setupLang = lang;
		return void afterRender();
	}
	setupRendered = false;
	app.replaceChildren(top, err, groupView(v));
	afterRender();
}

/**
 * Liaison avec le plugin : échecs de suite et dernier motif. Un échec isolé (appli ou plugin qui redémarre) ne vide pas
 * la page : elle garde le dernier état et n'affiche un bandeau qu'à partir de 3 échecs (environ 3 s).
 */
let failures = 0;
let linkProblem = "";
let renewAskedAt = 0;
const LINK_ALERT_AFTER = 3;

/** Billet de la page refusé (appli redémarrée, billet expiré) : demande à l'appli un nouveau cadre, au plus toutes les 10 s. */
function askRenew() {
	if (window.parent === window || Date.now() - renewAskedAt < 10_000) return;
	renewAskedAt = Date.now();
	window.parent.postMessage({ type: "sct.renew" }, "*");
}

async function refresh(force) {
	try {
		// Par le hub de l'appli, comme les commandes : le cadre isolé ne peut rien lire d'autre.
		const r = await fetch("_sct/cmd", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: "view", args: {} }) });
		if (!r.ok) {
			const j = await r.json().catch(() => ({}));
			throw new Error(typeof j.error === "string" && /^[a-z_]{1,40}$/.test(j.error) ? j.error : String(r.status));
		}
		last = (await r.json()).result;
		failures = 0;
		linkProblem = "";
	} catch (e) {
		failures++;
		// « Failed to fetch » : rien de lisible (appli arrêtée, ou refus sans en-tête CORS) ; sinon le motif de l'appli.
		linkProblem = e instanceof TypeError ? "network" : (e && e.message) || "network";
		if (linkProblem === "ticket_invalid") askRenew();
		if (!last) return void document.getElementById("app").replaceChildren(el("p", { class: "bad", text: t("unreachable", linkProblem === "network" ? "" : linkProblem) }), linkHelp());
	}
	render(last);
}

/** Exclusion : par le chef (code 4001), refus en salle d'attente, ou motif inconnu (ancien relais, faute). */
function exclusionText(v) {
	return t(v.exclusion === "excluded" ? "excludedByChef" : v.exclusion === "refused" ? "refusedByChef" : "excluded");
}

/** Bandeau de liaison perdue : ce qui se passe et quoi faire. */
function linkHelp() {
	const help = linkProblem === "ticket_invalid" ? "pageExpired" : linkProblem === "page_unavailable" || linkProblem === "plugin_not_listening" ? "pluginDown" : "linkLost";
	return el("p", { class: "muted small", text: t(help) });
}

refresh();
setInterval(refresh, 1000);
