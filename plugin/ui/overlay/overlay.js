// SPDX-License-Identifier: MPL-2.0
// Overlay de stream (source navigateur OBS) : lit /api/overlay chaque seconde et dessine une ligne par joueur.
// Style, fond et échelle viennent du plugin avec les lignes : un changement dans le panneau se voit tout de suite, l'adresse
// collée dans OBS ne change jamais. Valeur inconnue → défaut. La place se règle dans OBS :
// la liste part du haut à gauche et passe sur une colonne de plus, à droite, dès que la hauteur de la source manque.
// Texte seulement (textContent, createElementNS), rien ne bouge. Pas de réponse pendant 5 s : affichage effacé.
"use strict";

const NS = "http://www.w3.org/2000/svg";
const ov = document.getElementById("ov");
let COL = "col vA";

/** Apparence reçue du plugin (style a|c, fond, échelle 100|125|150). */
function applyLook(look) {
	const l = look && typeof look === "object" ? look : {};
	const style = l.style === "c" ? "c" : "a";
	const bg = typeof l.bg === "boolean" ? l.bg : style === "a";
	const scale = [100, 125, 150].includes(l.scale) ? l.scale : 100;
	ov.style.setProperty("--os", String(scale / 100));
	COL = "col v" + style.toUpperCase() + (style === "a" ? (bg ? "" : " nobg") : bg ? " bg" : "");
}

function h(tag, cls, text) {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (text != null) e.textContent = text;
	return e;
}

/** Trousse de secours (demande de médecin) : jamais une croix rouge, emblème protégé. */
function kit() {
	const s = document.createElementNS(NS, "svg");
	s.setAttribute("viewBox", "0 0 24 24");
	const bag = document.createElementNS(NS, "path");
	bag.setAttribute("class", "bag");
	bag.setAttribute("d", "M9 4h6a1 1 0 0 1 1 1v2h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h4V5a1 1 0 0 1 1-1zm1 2v1h4V6z");
	const sign = document.createElementNS(NS, "path");
	sign.setAttribute("class", "sign");
	sign.setAttribute("d", "M11 10h2v2.5h2.5v2H13V17h-2v-2.5H8.5v-2H11z");
	s.append(bag, sign);
	const w = h("span", "kit");
	w.append(s);
	return w;
}

/** Une ligne : pseudo, espace, [trousse], crans ; au sol / mort : pseudo, espace, [trousse], mention à droite. */
function line(r) {
	const c = h("div", "p");
	if (r.me) c.classList.add("me");
	c.append(h("span", "nm", r.nick), h("span", "gap"));
	if (r.state === "dead") {
		c.classList.add("dead");
		c.append(h("span", "st", "MORT"));
		return c;
	}
	if (r.medic) c.append(kit());
	if (r.state === "downed") {
		c.classList.add("down");
		c.append(h("span", "st", "AU SOL"));
		return c;
	}
	const hp = Number(r.health) || 0;
	c.classList.add(hp >= 4 ? "ok" : hp >= 2 ? "warn" : "bad");
	const cr = h("span", "crans");
	for (let i = 1; i <= 5; i++) cr.append(h("i", i <= hp ? "on" : ""));
	c.append(cr);
	return c;
}

/** Plugin arrêté ou overlay éteint : après 5 s sans réponse, l'affichage est effacé (jamais un état figé à l'antenne). */
const CLEAR_AFTER = 5;
let failures = 0;
function fail() {
	failures++;
	if (failures >= CLEAR_AFTER) {
		shown = [];
		ov.replaceChildren();
	}
}

/** Remplit une colonne jusqu'à la hauteur de la source, puis la suivante à droite (une ligne seule n'est jamais coupée). */
let shown = [];
function layout() {
	const max = window.innerHeight - 16; // marge de 8 px en haut et en bas (overlay.css)
	let col = h("div", COL);
	ov.replaceChildren(col);
	for (const r of shown) {
		const l = line(r);
		col.append(l);
		if (col.children.length > 1 && col.getBoundingClientRect().height > max) {
			col = h("div", COL);
			ov.append(col);
			col.append(l);
		}
	}
	if (!shown.length) ov.replaceChildren();
}
window.addEventListener("resize", layout); // source agrandie ou réduite dans OBS : colonnes refaites

const valid = (r) => r && typeof r.nick === "string" && /^[A-Za-z0-9_-]{1,16}$/.test(r.nick) && ["alive", "downed", "dead"].includes(r.state);

let version = null;
async function refresh() {
	try {
		const res = await fetch("/api/overlay", { cache: "no-store" });
		if (!res.ok) return fail();
		const data = await res.json();
		if (!data || !Array.isArray(data.rows)) return fail();
		failures = 0;
		// Plugin mis à jour (autre page servie) : OBS recharge la nouvelle page au lieu de garder l'ancienne en mémoire.
		if (typeof data.v === "string") {
			if (version !== null && data.v !== version) return location.reload();
			version = data.v;
		}
		applyLook(data.look);
		shown = data.rows.filter(valid);
		layout();
	} catch {
		fail(); // plugin arrêté, relancé ou overlay éteint
	}
}

refresh();
setInterval(refresh, 1000);
