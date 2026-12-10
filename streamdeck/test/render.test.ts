// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { dataUrl, dialSvg, keySvg } from "../src/render.ts";

test("touche : couleur selon l'état, textes échappés, coupés s'ils sont trop longs", () => {
	const svg = keySvg({ tone: "medic", icon: "kit", line1: "Demandé 00:07", line2: "<b>Lyra</b> arrive & co très très long" });
	assert.match(svg, /fill="#b3261e"/);
	assert.doesNotMatch(svg, /<b>/);
	assert.match(svg, /&#60;b&#62;Lyra/);
	assert.match(svg, /…<\/text>/);
	assert.match(keySvg({ tone: "paused", icon: "logo", line1: "En pause", line2: "x" }), /stroke="#f2a531" stroke-width="8"/);
});

test("touche : aucune croix, seulement la trousse", () => {
	const svg = keySvg({ tone: "idle", icon: "kit", line1: "Médecin", line2: "appuyer" });
	assert.match(svg, /M9 4h6a1 1 0/);
	assert.doesNotMatch(svg, /cross|croix/i);
});

test("touche Présence : logo WingPulse doré, pouls dans la couleur du fond, gris hors liaison, sans masque", () => {
	const idle = keySvg({ tone: "idle", icon: "logo", line1: "Présent", line2: "vitaux partagés" });
	assert.match(idle, /<path d="M60 16 L104 98 L60 82 L16 98 Z" fill="#e2b84a"/);
	assert.match(idle, /<path d="M10 66 H42[^"]*" fill="none" stroke="#0d1117"/);
	assert.doesNotMatch(idle, /mask/);
	const paused = keySvg({ tone: "paused", icon: "logo", line1: "En pause", line2: "appuyer" });
	assert.match(paused, /fill="#e2b84a"/);
	assert.match(paused, /stroke="#1d2530" stroke-width="7"/);
	const off = keySvg({ tone: "off", icon: "logo", line1: "Présence", line2: "Appli ?" });
	assert.doesNotMatch(off, /#e2b84a/);
	assert.match(off, /M60 16 L104 98 L60 82 L16 98 Z" fill="#6b7684"/);
});

test("molette : résumé rouge et jaune avec les nombres, gris à zéro", () => {
	const both = dialSvg({ type: "summary", title: "Demandes", medic: 2, backup: 0, none: "aucune", waiting: "en attente" });
	assert.match(both, /fill="#b3261e"/);
	assert.match(both, />2<\/text>/);
	assert.match(both, /fill="#141a21"/);
	assert.doesNotMatch(both, /animate|<set /, "rien ne bouge");
	const one = dialSvg({ type: "summary", title: "Renfort", medic: null, backup: 1, none: "aucune", waiting: "en attente" });
	assert.match(one, /fill="#c98a12"/);
	assert.match(one, /en attente/);
});

test("molette : une demande, avec sa position et l'action ; tenue sur fond vert", () => {
	const svg = dialSvg({ type: "item", title: "Médecin", kind: "medic", nick: "Lyra", detail: "Alpha · 01:24 · tu y vas", pos: "1/2", action: "✓ Soigné ?", mine: true });
	for (const s of ["Lyra", "1/2", "✓ Soigné ?", "#16261f"]) assert.ok(svg.includes(s), s);
});

test("touche : barre d'annulation en bas, remplie selon l'appui, absente sinon", () => {
	const face = { tone: "medic", icon: "kit", line1: "00:07", line2: "personne" } as const;
	assert.doesNotMatch(keySvg(face), /id="hold"/);
	const half = keySvg({ ...face, hold: 0.5 });
	assert.match(half, /<g id="hold"><rect x="12" y="130" width="120" height="8" rx="4" fill="#ffffff" opacity="0.3"\/><rect x="12" y="130" width="60" height="8" rx="4" fill="#ffffff"\/><\/g>/);
	assert.match(keySvg({ ...face, hold: 1 }), /width="120" height="8" rx="4" fill="#ffffff"\/><\/g>/);
	assert.match(keySvg({ ...face, tone: "backup", hold: 0.25 }), /width="30" height="8" rx="4" fill="#111111"\/>/, "couleur du texte de la touche");
});

test("molette : barre d'annulation sous la demande tenue", () => {
	const item = { type: "item", title: "Renfort", kind: "backup", nick: "Lyra", detail: "x", pos: "1/1", action: "Je suis là ?", mine: true } as const;
	assert.doesNotMatch(dialSvg(item), /id="hold"/);
	assert.match(dialSvg({ ...item, hold: 0.5 }), /<g id="hold"><rect x="16" y="91" width="174" height="4" rx="2" fill="#ffffff" opacity="0.3"\/><rect x="16" y="91" width="87" height="4" rx="2" fill="#f2a531"\/><\/g>/);
});

test("data URL en base64 (accepté par setImage et les écrans des molettes)", () => {
	const u = dataUrl("<svg/>");
	assert.match(u, /^data:image\/svg\+xml;base64,/);
	assert.equal(Buffer.from(u.split(",")[1]!, "base64").toString(), "<svg/>");
});
