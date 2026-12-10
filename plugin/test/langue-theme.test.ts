// SPDX-License-Identifier: MPL-2.0
// Langue et thème de la page : dictionnaires complets dans les deux langues, règle de choix de la langue (celle de
// l'appli, sinon l'anglais, sinon la seule disponible), réglage d'affichage du plugin, message de l'appli filtré.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Script, runInNewContext } from "node:vm";
import { runCommand } from "../src/commands.ts";
import { GroupEngine } from "../src/engine.ts";

const src = readFileSync(new URL("../ui/i18n.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const app = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const ctx: Record<string, unknown> = {};
runInNewContext(src + "\nthis.out = { I18N, LANGS, pickLang, reasonIn };", ctx);
const { I18N, LANGS, pickLang, reasonIn } = ctx.out as {
	I18N: Record<string, Record<string, unknown>>;
	LANGS: string[];
	pickLang: (w: unknown, available?: string[]) => string;
	reasonIn: (lang: string, r: string) => string;
};

test("français et anglais : mêmes clés, même forme (texte, fonction, liste)", () => {
	assert.deepEqual([...LANGS], ["fr", "en"]);
	const kind = (v: unknown) => (Array.isArray(v) ? `liste ${v.length}` : typeof v === "object" && v !== null ? `objet ${Object.keys(v).sort().join(",")}` : typeof v);
	assert.deepEqual(Object.keys(I18N.en!).sort(), Object.keys(I18N.fr!).sort());
	for (const k of Object.keys(I18N.fr!)) assert.equal(kind(I18N.en![k]), kind(I18N.fr![k]), k);
	for (const l of LANGS) for (const [k, v] of Object.entries(I18N[l]!)) if (typeof v === "string") assert.ok(v.length > 0, `${l}.${k}`);
});

test("chaque texte appelé par la page existe dans les dictionnaires", () => {
	const keys = new Set([...app.matchAll(/\bt\("([A-Za-z0-9]+)"/g)].map((m) => m[1]!));
	assert.ok(keys.size > 80, `${keys.size} clés seulement`);
	// `t` est la fonction de traduction : aucune variable locale ne doit la masquer.
	assert.doesNotMatch(app, /\b(const|let|var)\s+t\b|\(\s*t\s*[,)]|\bt\s*=>/);
	for (const k of keys) assert.ok(Object.hasOwn(I18N.fr!, k), k);
	// Plus aucun texte français en dur dans la page (hors commentaires).
	const code = app.split("\n").filter((l) => !/^\s*(\/\/|\/\*\*|\*)/.test(l)).join("\n");
	assert.doesNotMatch(code, /"[^"]*\b(groupe|relais|médecin|renfort|Réglages|Rôle)\b[^"]*"/);
});

test("langue : celle de l'appli si proposée, sinon l'anglais, sinon la seule disponible", () => {
	assert.equal(pickLang("fr"), "fr");
	assert.equal(pickLang("fr-FR"), "fr");
	assert.equal(pickLang("en"), "en");
	assert.equal(pickLang("de"), "en");
	assert.equal(pickLang(undefined), "en");
	assert.equal(pickLang("de", ["fr"]), "fr");
	assert.equal(pickLang("de", ["es", "fr"]), "es");
	assert.equal(pickLang("fr", ["fr"]), "fr");
});

test("messages d'erreur du plugin traduits en anglais, inchangés en français", () => {
	assert.equal(reasonIn("en", "réservé au chef"), "group lead only");
	assert.equal(reasonIn("en", "paramètre ally invalide"), "invalid parameter ally");
	assert.equal(reasonIn("fr", "réservé au chef"), "réservé au chef");
	assert.equal(reasonIn("en", "autre chose"), "autre chose");
});

test("réglage d'affichage : « comme l'appli » par défaut, choix gardé, valeurs inconnues refusées", async () => {
	const e = new GroupEngine();
	e.setAppLang("fr-FR");
	let v = e.view();
	assert.deepEqual(v.display, { theme: "app", lang: "app" });
	assert.equal(v.appLang, "fr");
	await runCommand(e, "display", { theme: "light", lang: "en" });
	v = e.view();
	assert.deepEqual(v.display, { theme: "light", lang: "en" });
	await assert.rejects(runCommand(e, "display", { theme: "rose", lang: "en" }), /thème inconnu/);
	await assert.rejects(runCommand(e, "display", { theme: "dark", lang: "de" }), /langue inconnue/);
	await assert.rejects(runCommand(e, "display", { theme: "dark" }), /paramètre lang invalide/);
	assert.deepEqual(e.view().display, { theme: "light", lang: "en" });
	e.setAppLang("<script>");
	assert.equal(e.view().appLang, null);
	e.setAppLang(undefined);
	assert.equal(e.view().appLang, null);
});

test("message de l'appli : accepté seulement du cadre parent à la même adresse, couleurs #rrggbb seulement", () => {
	assert.match(app, /e\.source !== window\.parent/);
	assert.match(app, /e\.origin !== location\.origin/);
	assert.match(app, /d\.type !== "sct\.host"/);
	assert.match(app, /HEX = \/\^#\[0-9a-f\]\{6\}\$\/i/);
	const code = app.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
	assert.doesNotMatch(code, /innerHTML|insertAdjacentHTML|cssText/);
});

test("feuille de style : aucune variable définie par elle-même, carte « moi » non collante sur petit écran", () => {
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:([^;}]*)/g)) assert.ok(!m[2]!.includes(`var(${m[1]})`), `${m[1]} se référence elle-même`);
	assert.match(css, /@media \(max-width:760px\),\(max-height:600px\)\{\.me\.sticky\{position:static/);
});

test("les textes de l'overlay existent dans les deux langues, et aucune croix ✚", () => {
	for (const l of LANGS) {
		for (const k of ["streamTitle", "streamPort", "streamApply", "streamBusy", "streamDelay", "streamNow", "streamCustom", "streamStyle", "streamStyleA", "streamStyleC", "streamBg", "streamBgDark", "streamBgNone", "streamScale", "streamCopy", "streamFillHelp", "options", "close", "secProfile", "secDisplay", "secStream", "secPrivacy", "secUpdates", "secProfileSub", "secDisplaySub", "secStreamSub", "secPrivacySub", "pillLive", "pillBusy", "pillOff", "pillTip", "streamLive", "streamOffShort", "streamSteps", "streamPreview", "streamAdvanced", "streamPortHelp", "streamAll", "streamOnSub", "privacyAppear", "privacyAppearSub", "streamOr", "streamSeconds"]) {
			assert.ok(I18N[l]![k] !== undefined, `${l}.${k}`);
		}
		for (const [k, v] of Object.entries(I18N[l]!)) {
			const s = typeof v === "function" ? String((v as (x: string) => unknown)("X")) : JSON.stringify(v);
			assert.doesNotMatch(s, /✚/, `${l}.${k}`);
		}
	}
	assert.match(String(I18N.fr!.privacyAppearSub), /en direct ou en différé/);
	assert.match(String(I18N.en!.privacyAppearSub), /live or delayed/);
	assert.doesNotMatch(app, /M9\.5 3\.5h5v6h6v5h-6v6h-5v-6h-6v-5h6z/, "la croix de l'anneau est remplacée par la trousse");
});

test("panneau de l'overlay : la case ne fige pas la page, la copie ne touche pas au lien du groupe", () => {
	assert.doesNotMatch(app, /\.opts input"/, "garde de redessin limitée aux champs numériques");
	assert.match(app, /\.opts input\[type=number\]/);
	const box = app.slice(app.indexOf("function streamSection"), app.indexOf("function updatesSection"));
	assert.ok(box.length > 0);
	assert.doesNotMatch(box, /copyLink\(/, "l'adresse OBS a sa propre copie, jamais celle du lien secret");
});

test("page OBS : affichage effacé quand le plugin ne répond plus", () => {
	const js = readFileSync(new URL("../ui/overlay/overlay.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(js, /failures\s*>=\s*CLEAR_AFTER/);
	assert.match(js, /ov\.replaceChildren\(\)/);
});

test("page OBS : plus de coin, colonnes côte à côte quand la hauteur manque", () => {
	const js = readFileSync(new URL("../ui/overlay/overlay.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	const css = readFileSync(new URL("../ui/overlay/overlay.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.doesNotMatch(js + css + app, /corner/, "le coin se règle dans OBS, plus dans l'overlay");
	assert.match(js, /innerHeight/, "la hauteur de la source décide du nombre de colonnes");
	assert.match(js, /addEventListener\("resize"/, "source redimensionnée : colonnes refaites");
	assert.doesNotMatch(js, /URLSearchParams|location\.search/, "apparence lue sur le plugin, jamais dans l'adresse (OBS la garderait figée)");
	assert.match(js, /data\.look/);
	assert.doesNotMatch(app, /\?style=/, "adresse OBS fixe, sans réglages");
	assert.match(css, /\.col\{flex:none/, "colonnes de largeur fixe, jamais écrasées");
	for (const l of LANGS) assert.doesNotMatch(JSON.stringify(Object.keys(I18N[l]!)), /streamCorner/, l);
});

test("page OBS, style C : le fond ne change que la couleur, jamais la taille", () => {
	const css = readFileSync(new URL("../ui/overlay/overlay.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	const bgRule = /\.col\.vC\.bg\{([^}]*)\}/.exec(css)?.[1] ?? "";
	assert.ok(bgRule.includes("background"), "règle du fond sombre trouvée");
	assert.doesNotMatch(bgRule, /width|padding|gap|font/, "mêmes dimensions avec ou sans fond");
});

test("page OBS : se recharge seule quand le plugin sert une autre version de la page", () => {
	const js = readFileSync(new URL("../ui/overlay/overlay.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(js, /data\.v/);
	assert.match(js, /location\.reload\(\)/);
});

test("options : panneau à rubriques, pastille du stream, « Quitter le groupe » hors des options", () => {
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.doesNotMatch(app, /details", \{ class: "menu"/, "plus de petite boîte qui sort de l'écran");
	for (const f of ["function optionsDrawer", "function streamPill", "function quickStream", "function streamSection", "function updatesSection"]) assert.ok(app.includes(f), f);
	assert.match(app, /key === "Escape"/, "Échap ferme le panneau et le menu rapide");
	const drawer = app.slice(app.indexOf("function optionsDrawer"), app.indexOf("function streamPill"));
	assert.doesNotMatch(drawer, /"leave"/, "Quitter le groupe n'est plus dans les options");
	const group = app.slice(app.indexOf("function groupView"), app.indexOf("let pointerDown"));
	assert.match(group, /confirmButton\("leave"/, "Quitter le groupe en bas de la page du groupe");
	const pill = app.slice(app.indexOf("function streamPill"), app.indexOf("function quickStream"));
	assert.match(pill, /s\.used/, "pas de pastille tant que l'overlay n'a jamais servi");
	assert.match(pill, /s\.visible/, "nombre de joueurs visibles sur la pastille");
	assert.match(css, /\.drawer\{[^}]*position:fixed/, "panneau fixé à l'écran, jamais coupé");
});

test("les scripts de la page se compilent (un nom déclaré deux fois laisse la page vide)", () => {
	for (const f of ["../ui/app.js", "../ui/i18n.js", "../ui/overlay/overlay.js"]) {
		assert.doesNotThrow(() => new Script(readFileSync(new URL(f, import.meta.url), "utf8").replace(/\r\n/g, "\n"), { filename: f }), f);
	}
});

test("l'aperçu de l'overlay n'emprunte pas les classes de la page (.me, .ok… colorent ou encadrent)", () => {
	const f = app.slice(app.indexOf("function overlayPreview("), app.indexOf("function quickStream("));
	assert.ok(f.length > 0);
	for (const c of ["me", "ok", "warn", "bad", "down", "dead", "p"]) assert.doesNotMatch(f, new RegExp(`class: "${c}"|" ${c}"|\.add\("${c}"\)|"${c}" :`), c);
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	for (const c of ["pr", "self", "hok", "hwarn", "hbad", "hdown", "hdead"]) assert.match(f, new RegExp(`"${c}"|" ${c}"`), c);
	assert.match(css, /\.prev \.vA \.pr\.self \.nm/);
});

test("el() aplatit les enfants à toute profondeur (une rubrique = tableau de titre + lignes, sinon « [object …] »)", () => {
	const src = app.slice(app.indexOf("function el("), app.indexOf("\n}\n", app.indexOf("function el(")) + 2);
	const node = (tag: string) => ({ tag, kids: [] as unknown[], text: "", setAttribute() {}, addEventListener() {}, append(...k: unknown[]) { this.kids.push(...k); } });
	const document = { createElement: node, createTextNode: (t: string) => ({ text: t }) };
	const el = runInNewContext(src + "; el", { document }) as (t: string, p: object, ...c: unknown[]) => { kids: { tag?: string; text?: string }[] };
	const out = el("section", {}, [[node("h3"), node("p")], node("div")], "x");
	assert.deepEqual(out.kids.map((k) => k.tag ?? k.text), ["h3", "p", "div", "x"]);
});

test("options : panneau plus large, et bouton pour l'ouvrir en pleine page (rubriques à gauche)", () => {
	const drawer = app.slice(app.indexOf("function optionsDrawer"), app.indexOf("function streamPill"));
	assert.match(drawer, /"drawer opts" \+ \(optFull \? " full" : ""\)/, "classe full en pleine page");
	assert.match(drawer, /"aria-pressed": optFull/, "bouton Agrandir avec son état");
	assert.match(drawer, /optFull = !optFull/, "le bouton bascule le mode");
	assert.match(drawer, /class: "dmain"/, "rubriques et contenu dans un même bloc (colonnes en pleine page)");
	for (const k of ["optFull", "optPanel"]) {
		assert.equal(typeof I18N.fr![k], "string", k);
		assert.equal(typeof I18N.en![k], "string", k);
	}
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(css, /\.drawer\{[^}]*width:min\(600px,100%\)/, "panneau de 600 px");
	assert.match(css, /\.drawer\.full\{[^}]*left:0/, "pleine page : tout l'écran");
	assert.match(css, /\.drawer\.full \.dmain\{[^}]*grid-template-columns/, "pleine page : rubriques à gauche");
});

test("options et menu rapide gardent leur ascenseur : couche à part, jamais redessinée (la page l'est chaque seconde)", () => {
	const render = app.slice(app.indexOf("function render(v)"), app.indexOf("setInterval(refresh"));
	assert.doesNotMatch(render, /optionsDrawer\(v\)|quickStream\(v\)/, "plus dans la barre redessinée");
	assert.match(render, /syncLayers\(v\)/, "couche synchronisée à chaque dessin");
	const sync = app.slice(app.indexOf("function syncLayers("), app.indexOf("\n}\n", app.indexOf("function syncLayers(")));
	assert.ok(sync.length > 0, "syncLayers existe");
	// L'élément qui défile reste le même : seul son contenu change, le navigateur garde la position, le glisser de
	// l'ascenseur et le défilement doux ne sont plus coupés.
	assert.match(sync, /layer\.body\.replaceChildren\(/);
	assert.match(sync, /layer\.quick\.replaceChildren\(\.\.\.q\.flat\(Infinity\)\)/, "contenu aplati comme el() (sinon « [object HTMLDivElement] »)");
	assert.match(sync, /layer\.body\.replaceChildren\(\.\.\.d\.sections\.flat\(Infinity\)\)/);
	assert.match(sync, /classList\.toggle\("noscroll"/, "la page derrière ne défile plus");
	assert.doesNotMatch(app, /scrollTop = optScroll/, "plus de position rejouée depuis un événement scroll en retard");
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(css, /html\.noscroll\{overflow:hidden\}/);
	assert.match(css, /\.dbody\{[^}]*overscroll-behavior:contain/);
});

test("options : tout en bas, la dernière rubrique est marquée (elle ne peut pas monter jusqu'en haut)", () => {
	const src = app.slice(app.indexOf("function markNav("), app.indexOf("\n}\n", app.indexOf("function markNav(")) + 2);
	const secs = ["display", "stream", "updates"].map((sec, i) => ({ dataset: { sec }, offsetTop: [0, 300, 900][i] }));
	const buttons = secs.map((s) => ({ dataset: { sec: s.dataset.sec }, cur: "", setAttribute(_k: string, v: string) { this.cur = v; } }));
	const document = { querySelectorAll: () => buttons };
	const markNav = runInNewContext(src + "; markNav", { document, optPicked: null }) as (b: object) => void;
	const body = (scrollTop: number) => ({ scrollTop, clientHeight: 500, scrollHeight: 1300, querySelectorAll: () => secs, querySelector: () => secs[0] });
	markNav(body(800)); // tout en bas : 800 + 500 = 1300
	assert.deepEqual(buttons.map((b) => b.cur), ["false", "false", "true"]);
	markNav(body(310));
	assert.deepEqual(buttons.map((b) => b.cur), ["false", "true", "false"]);
});

test("options : la rubrique cliquée reste marquée même si elle ne peut pas monter en haut (Confidentialité → pas Mises à jour)", () => {
	const src = app.slice(app.indexOf("function markNav("), app.indexOf("\n}\n", app.indexOf("function markNav(")) + 2);
	const secs = ["display", "privacy", "updates"].map((sec, i) => ({ dataset: { sec }, offsetTop: [0, 700, 900][i] }));
	const buttons = secs.map((s) => ({ dataset: { sec: s.dataset.sec }, cur: "", setAttribute(_k: string, v: string) { this.cur = v; } }));
	const body = { scrollTop: 800, clientHeight: 500, scrollHeight: 1300, querySelectorAll: () => secs, querySelector: () => secs[0] };
	const markNav = runInNewContext(src + "; markNav", { document: { querySelectorAll: () => buttons }, optPicked: "privacy" }) as (b: object) => void;
	markNav(body);
	assert.deepEqual(buttons.map((b) => b.cur), ["false", "true", "false"]);
	assert.match(app, /optPicked = id/, "le clic sur un raccourci retient la rubrique");
	assert.match(app, /"wheel", "touchstart", "keydown", "pointerdown"/, "un défilement à la main la relâche");
});

test("page : ligne de titre fixée (options et état toujours là), ma barre juste dessous ; cartes de même taille", () => {
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(css, /\.top\{[^}]*position:sticky;top:0/, "ligne de titre fixée");
	assert.match(css, /\.me\.sticky\{[^}]*top:var\(--toph/, "ma barre sous la ligne de titre");
	assert.match(css, /\.quick\{[^}]*top:calc\(var\(--toph/, "menu rapide sous la ligne de titre");
	assert.match(app, /setProperty\("--toph"/, "hauteur réelle de la ligne de titre (elle passe sur deux lignes en fenêtre étroite)");
	assert.match(css, /\.grid\{[^}]*grid-auto-rows:1fr/, "même hauteur dans une grille");
	assert.match(css, /\.card\{[^}]*display:flex;flex-direction:column/);
	assert.match(css, /\.card \.tags\{[^}]*flex-wrap:nowrap;overflow:hidden/, "étiquettes sur une seule ligne : même hauteur partout");
	const card = app.slice(app.indexOf("function allyCard("), app.indexOf("let menuFor"));
	assert.match(card, /class: "tags"/);
});

test("demande de médecin simplifiée : une ligne courte, une trousse sur la carte, des boutons courts", () => {
	const req = app.slice(app.indexOf("function requestsSection("), app.indexOf("function allyCard("));
	const medicRow = req.slice(req.indexOf("medic.map("), req.indexOf("backup.map("));
	assert.doesNotMatch(medicRow, /kitIcon\(\), t\("medicRequest"\)|t\("since"/, "plus de gros badge ni de « depuis » (le libellé reste en info-bulle)");
	assert.match(medicRow, /kitIcon\(/);
	const card = app.slice(app.indexOf("function allyCard("), app.indexOf("let menuFor"));
	assert.doesNotMatch(card, /t\("medicRequest"\)\)/, "plus de badge sur la carte");
	assert.match(card, /class: "medflag"/, "une trousse rouge à côté du pseudo");
	const me = app.slice(app.indexOf("function meBar("), app.indexOf("function arrivedButton("));
	assert.match(me, /t\(med \? "medicShort" : "backupShort"\)/, "boutons courts");
	assert.match(me, /title: t\(med \? "callMedic" : "askBackup"\)/, "le texte complet en info-bulle");
	for (const k of ["medicShort", "backupShort"]) for (const l of ["fr", "en"]) assert.equal(typeof I18N[l]![k], "string", l + "." + k);
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(css, /\.me \.slot\{[^}]*flex-direction:row/, "ma demande en cours sur une ligne");
	assert.match(css, /\.medflag\{/);
});

test("glisser-déposer : ordre perso appliqué (nouveaux venus à la fin), déplacement avant / après une carte", () => {
	const fn = (name: string) => app.slice(app.indexOf("function " + name + "("), app.indexOf("\n}\n", app.indexOf("function " + name + "(")) + 2);
	const ctx = runInNewContext(fn("arrange") + fn("moveId") + "; ({ arrange, moveId })", {}) as {
		arrange: (allies: { id: string }[], order: string[]) => { id: string }[];
		moveId: (ids: string[], drag: string, target: string, after: boolean) => string[];
	};
	const allies = ["a", "b", "c", "d"].map((id) => ({ id }));
	assert.deepEqual(ctx.arrange(allies, ["c", "a"]).map((x) => x.id), ["c", "a", "b", "d"], "ordre perso, puis l'ordre d'arrivée");
	assert.deepEqual(ctx.arrange(allies, ["z", "b"]).map((x) => x.id), ["b", "a", "c", "d"], "un parti n'a plus de place");
	assert.deepEqual(ctx.moveId(["a", "b", "c", "d"], "d", "b", false), ["a", "d", "b", "c"]);
	assert.deepEqual(ctx.moveId(["a", "b", "c", "d"], "a", "c", true), ["b", "c", "a", "d"]);
	assert.deepEqual(ctx.moveId(["a", "b", "c"], "b", "b", true), ["a", "b", "c"], "lâché sur soi : rien ne change");
	// Branchement : cartes glissables, ordre envoyé au plugin, escouade changée par le chef, pas de redessin pendant le glisser.
	const card = app.slice(app.indexOf("function allyCard("), app.indexOf("let menuFor"));
	assert.match(card, /\.\.\.dragProps\(v, a, squad\)/, "chaque carte est glissable");
	assert.match(app, /draggable: "true"/);
	assert.match(app, /cmd\("order", \{ ids: /);
	assert.match(app, /cmd\("assign", \{ ally: /, "le chef dépose dans une autre escouade");
	const render = app.slice(app.indexOf("function render(v)"), app.indexOf("setInterval(refresh"));
	assert.match(render, /if \(dragId\) return void \(renderPending = true\)/, "le glisser HTML annule le pointeur : le garde doit tenir");
	const group = app.slice(app.indexOf("function groupView("), app.indexOf("let pointerDown"));
	assert.match(group, /arrange\(v\.allies, v\.order/, "plus de tri automatique par urgence");
});

test("escouades : mon escouade a sa propre classe (pas « mine », déjà prise par un autre bloc qui la mettait en ligne)", () => {
	const secs = app.slice(app.indexOf("function allySections("), app.indexOf("\n}\n", app.indexOf("function allySections(")));
	assert.doesNotMatch(secs, /" mine"/);
	assert.match(secs, /" mysquad"/);
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(css, /\.sec\.mysquad>h2\{/);
});

test("escouades pour le glisser-déposer : vides affichées au chef, carte rangée tout de suite (sans attendre ~20 s le réseau)", () => {
	const secs = app.slice(app.indexOf("function allySections("), app.indexOf("\n}\n", app.indexOf("function allySections(")));
	assert.match(secs, /v\.isChef \? v\.squads\.map\(\(q\) => q\.index\)/, "le chef voit toutes les escouades, même vides");
	assert.match(secs, /t\("dropHere"\)/, "une escouade vide invite à y déposer");
	assert.match(secs, /const sq = \(a\) =>[^\n]*squadWanted/, "le chef range la carte selon sa demande, pas l'accusé du joueur");
	const drop = app.slice(app.indexOf("function dropOn("), app.indexOf("\n}\n", app.indexOf("function dropOn(")));
	assert.match(drop, /a\.squadWanted = squad/, "à l'écran tout de suite");
	for (const l of ["fr", "en"]) assert.equal(typeof I18N[l]!.dropHere, "string");
});

test("renfort comme médecin : une icône sur la carte et une ligne courte dans les demandes", () => {
	const card = app.slice(app.indexOf("function allyCard("), app.indexOf("let menuFor"));
	assert.doesNotMatch(card, /t\("backupTag"\)/, "plus de gros badge RENFORT sur la carte");
	assert.match(card, /class: "bkflag"/);
	const req = app.slice(app.indexOf("function requestsSection("), app.indexOf("// ---------- ordre des cartes"));
	const row = req.slice(req.indexOf("backup.map("));
	assert.doesNotMatch(row, /t\("backupTag"\)|t\("sinceVoice"/);
	assert.match(row, /t\("voiceWhere"\)/, "le lieu se dit toujours en vocal, en court");
	for (const k of ["voiceWhere", "backupRequest"]) for (const l of ["fr", "en"]) assert.equal(typeof I18N[l]![k], "string", l + "." + k);
	const css = readFileSync(new URL("../ui/style.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
	assert.match(css, /\.bkflag\{/);
});

test("glisser sur une carte : l'escouade est celle de la section affichée, pas l'accusé du joueur visé (sinon retour dans « Sans escouade »)", () => {
	const props = app.slice(app.indexOf("const dragProps"), app.indexOf("function allyCard("));
	assert.match(props, /^const dragProps = \(v, a, squad\) =>/);
	assert.match(props, /dropOn\(v, a\.id, dropSide\(e\), squad\)/);
	assert.doesNotMatch(props, /a\.squad/, "jamais l'escouade confirmée de la carte visée");
	const card = app.slice(app.indexOf("function allyCard("), app.indexOf("let menuFor"));
	assert.match(card, /^function allyCard\(a, v, squad\)/);
	assert.match(card, /\.\.\.dragProps\(v, a, squad\)/);
	const secs = app.slice(app.indexOf("function allySections("), app.indexOf("\n}\n", app.indexOf("function allySections(")));
	assert.match(secs, /allyCard\(a, v, squad\)/, "la grille donne son escouade à ses cartes");
});

test("escouades : compteur n/6 à côté du titre, plus de textes d'aide", () => {
	const form = app.slice(app.indexOf("function squadsForm("), app.indexOf("\n}\n", app.indexOf("function squadsForm(")));
	assert.match(form, /t\("squadsTitle"\)[^\n]*list\.length \+ "\/6"/, "compteur à côté du titre");
	const prep = app.slice(app.indexOf("function prepFolds("), app.indexOf("\n}\n", app.indexOf("function prepFolds(")));
	assert.match(prep, /list\.length \+ "\/6"/, "même compteur dans le pli de préparation");
	for (const k of ["squadsHint", "squadMax", "prepHint", "squadsReady", "squadsNone"]) {
		assert.ok(!app.includes(`t("${k}"`), k + " n'est plus affiché");
		assert.ok(!src.includes("\t" + k + ":"), k + " retiré des langues");
	}
});

test("pied de page du groupe retiré (« Aucun lieu n'est envoyé… ») : déjà dit par la ligne du renfort", () => {
	assert.ok(!app.includes('t("footer"'), "plus affiché");
	assert.ok(!src.includes("\tfooter:"), "retiré des langues");
});
