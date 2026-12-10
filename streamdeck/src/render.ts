// SPDX-License-Identifier: MPL-2.0
// Dessins des touches (144 × 144) et de l'écran des molettes (200 × 100), en SVG. Couleurs de la page du groupe ;
// trousse de secours, jamais une croix. Aucun texte reçu n'entre sans échappement.

import type { DialFace, Icon, KeyFace, Tone } from "./model.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Coupe un texte trop long pour sa place. */
const fit = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max - 1).join("")}…` : s);
const FONT = `font-family="Segoe UI, Arial, sans-serif"`;
export const dataUrl = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;

const KIT_BAG = "M9 4h6a1 1 0 0 1 1 1v2h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h4V5a1 1 0 0 1 1-1zm1 2v1h4V6z";
const KIT_SIGN = "M11 10h2v2.5h2.5v2H13V17h-2v-2.5H8.5v-2H11z";

/** Logo WingPulse (assets/icone/wingpulse-petit.svg, © Sokren, hors licence MPL), grille 120 × 120. */
const WING = "M60 16 L104 98 L60 82 L16 98 Z";
const PULSE = "M10 66 H42 L50 52 L59 80 L68 44 L76 66 H110";
const GOLD = "#e2b84a";

/**
 * Icône 24 × 24 posée en (x, y) à l'échelle `k`, couleur `c`. Le pouls du logo est tracé dans la couleur du fond `bg`
 * (pas de masque : le rendu SVG de Stream Deck ne les garantit pas).
 */
function icon(kind: Icon, x: number, y: number, k: number, c: string, bg = "#000"): string {
	if (kind === "logo") {
		return `<g transform="translate(${x} ${y}) scale(${k / 5})" stroke-linejoin="round" stroke-linecap="round"><path d="${WING}" fill="${c}" stroke="${c}" stroke-width="4"/><path d="${PULSE}" fill="none" stroke="${bg}" stroke-width="7"/></g>`;
	}
	const g = (inner: string) => `<g transform="translate(${x} ${y}) scale(${k})" fill="none" stroke="${c}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${inner}</g>`;
	if (kind === "kit") return g(`<path d="${KIT_BAG}"/><path d="${KIT_SIGN}" fill="${c}" stroke="none"/>`);
	if (kind === "flag") return g(`<path d="M6 3v18"/><path d="M6 4h11l-2.5 4L17 12H6z" fill="${c}"/>`);
	return "";
}

/** Barre d'annulation : fond pâle et part remplie (`fill` de 0 à 1). */
function holdBar(x: number, y: number, w: number, h: number, fill: number, c: string): string {
	const r = h / 2;
	return `<g id="hold"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="#ffffff" opacity="0.3"/><rect x="${x}" y="${y}" width="${Math.round(w * fill)}" height="${h}" rx="${r}" fill="${c}"/></g>`;
}

const TONES: Record<Tone, { bg: string; fg: string; border?: string }> = {
	idle: { bg: "#0d1117", fg: "#e9edf2" },
	medic: { bg: "#b3261e", fg: "#ffffff" },
	backup: { bg: "#c98a12", fg: "#111111" },
	ok: { bg: "#127a58", fg: "#ffffff" },
	paused: { bg: "#1d2530", fg: "#e9edf2", border: "#f2a531" },
	off: { bg: "#0d1117", fg: "#6b7684" },
};

export function keySvg(f: KeyFace): string {
	const c = TONES[f.tone];
	const border = c.border ? `<rect x="5" y="5" width="134" height="134" rx="14" fill="none" stroke="${c.border}" stroke-width="8"/>` : "";
	const ic = f.icon === "logo" && f.tone !== "off" ? GOLD : c.fg;
	const top = f.icon ? icon(f.icon, 48, 20, 2, ic, c.bg) : "";
	const y1 = f.icon ? 98 : 66;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">` +
		`<rect width="144" height="144" fill="${c.bg}"/>${border}${top}` +
		`<text x="72" y="${y1}" ${FONT} font-size="${[...f.line1].length <= 8 ? 26 : 20}" font-weight="700" fill="${c.fg}" text-anchor="middle">${esc(fit(f.line1, 11))}</text>` +
		`<text x="72" y="${y1 + 25}" ${FONT} font-size="${[...f.line2].length <= 13 ? 19 : 16}" fill="${c.fg}" text-anchor="middle" opacity="0.92">${esc(fit(f.line2, 16))}</text>` +
		(f.hold !== undefined ? holdBar(12, 130, 120, 8, f.hold, c.fg) : "") +
		`</svg>`
	);
}

const RED = "#b3261e", YELLOW = "#c98a12", DIM = "#141a21";

export function dialSvg(f: DialFace): string {
	let body = "";
	const title = `<text x="10" y="18" ${FONT} font-size="13" fill="#8a95a3">${esc(fit(f.title.toUpperCase(), 22))}</text>`;
	if (f.type === "off") {
		body = `<text x="10" y="62" ${FONT} font-size="18" fill="#6b7684">${esc(fit(f.text, 20))}</text>`;
	} else if (f.type === "summary") {
		const boxes = ([["medic", f.medic], ["backup", f.backup]] as const).filter(([, n]) => n !== null) as [string, number][];
		const w = boxes.length === 2 ? 88 : 180;
		boxes.forEach(([kind, n], i) => {
			const x = 10 + i * 92;
			const on = n > 0;
			const bg = on ? (kind === "medic" ? RED : YELLOW) : DIM;
			const fg = on ? (kind === "medic" ? "#ffffff" : "#111111") : "#5d6876";
			body += `<rect x="${x}" y="30" width="${w}" height="60" rx="8" fill="${bg}"/>`;
			body += icon(kind === "medic" ? "kit" : "flag", x + 8, 46, 1.2, fg);
			body += `<text x="${x + 42}" y="72" ${FONT} font-size="30" font-weight="700" fill="${fg}">${n}</text>`;
			if (boxes.length === 1) body += `<text x="${x + 80}" y="68" ${FONT} font-size="16" fill="${fg}">${esc(on ? f.waiting : f.none)}</text>`;
		});
	} else {
		const bar = f.kind === "medic" ? "#ff4d4f" : "#f2a531";
		const bg = f.mine ? `<rect x="4" y="24" width="192" height="72" rx="6" fill="#16261f"/>` : "";
		body =
			`${bg}<rect x="4" y="24" width="5" height="72" fill="${bar}"/>` +
			`<text x="190" y="18" ${FONT} font-size="13" fill="#8a95a3" text-anchor="end">${esc(f.pos)}</text>` +
			`<text x="16" y="48" ${FONT} font-size="22" font-weight="700" fill="#e9edf2">${esc(fit(f.nick, 14))}</text>` +
			`<text x="16" y="68" ${FONT} font-size="13" fill="#a3adba">${esc(fit(f.detail, 28))}</text>` +
			`<text x="16" y="88" ${FONT} font-size="15" font-weight="600" fill="${f.mine ? "#7fe0b8" : "#c8d0da"}">${esc(fit(f.action, 22))}</text>` +
			(f.hold !== undefined ? holdBar(16, 91, 174, 4, f.hold, bar) : "");
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#000"/>${title}${body}</svg>`;
}
