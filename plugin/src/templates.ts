// SPDX-License-Identifier: MPL-2.0
// Modèles de groupe : un nom d'orga et des escouades préparées, gardés sous un nom (10 au plus) pour être repris d'un
// clic à l'accueil, exportés en texte (à copier) et importés en collant ce texte. Lecture stricte : liste blanche,
// aucun autre champ, rien d'exécuté ; un texte importé ne contient jamais de joueur, de lien ni de clé.

export const TEMPLATE_MAX = 10;
export const TEMPLATE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9 _-]{0,19}$/;
const ORG = /^[A-Za-z0-9_-]{1,12}$/;
const SQUAD_NAME = /^[A-Za-z0-9_-]{0,12}$/;
const KINDS = ["group", "raid", "squadron"] as const;
/** Taille maximale d'un texte importé. */
export const IMPORT_MAX = 2000;

export interface PreparedSquad {
	index: number;
	kind: (typeof KINDS)[number];
	name: string;
}

export interface Template {
	name: string;
	org: string | null;
	squads: PreparedSquad[];
}

/** Escouades : 6 au plus, numéros 1 à 6 distincts, valeurs de la liste blanche ; le reste est écarté. */
export function cleanSquads(raw: unknown): PreparedSquad[] {
	if (!Array.isArray(raw)) return [];
	const out: PreparedSquad[] = [];
	for (const q of raw.slice(0, 6) as { index?: unknown; kind?: unknown; name?: unknown }[]) {
		if (typeof q !== "object" || q === null) continue;
		const { index, kind, name } = q;
		if (typeof index !== "number" || !Number.isInteger(index) || index < 1 || index > 6 || out.some((x) => x.index === index)) continue;
		if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind) || typeof name !== "string" || !SQUAD_NAME.test(name)) continue;
		out.push({ index, kind: kind as PreparedSquad["kind"], name });
	}
	return out.sort((a, b) => a.index - b.index);
}

/** Un modèle valide, ou `null`. */
export function cleanTemplate(raw: unknown): Template | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const o = raw as { name?: unknown; org?: unknown; squads?: unknown };
	if (typeof o.name !== "string" || !TEMPLATE_NAME.test(o.name)) return null;
	const org = typeof o.org === "string" && ORG.test(o.org) ? o.org : null;
	return { name: o.name, org, squads: cleanSquads(o.squads) };
}

/** Modèles gardés : 10 au plus, noms distincts. */
export function cleanTemplates(raw: unknown): Template[] {
	if (!Array.isArray(raw)) return [];
	const out: Template[] = [];
	for (const r of raw) {
		const t = cleanTemplate(r);
		if (t && !out.some((x) => x.name === t.name) && out.length < TEMPLATE_MAX) out.push(t);
	}
	return out;
}

/** Texte d'export (à copier) : `{"wingpulse":"modele","v":1,…}`. */
export function exportTemplate(t: Template): string {
	return JSON.stringify({ wingpulse: "modele", v: 1, name: t.name, org: t.org, squads: t.squads });
}

/** Lecture d'un texte collé : refusé s'il n'est pas un modèle WingPulse v1 valide (champs inconnus refusés). */
export function importTemplate(text: string): Template {
	if (text.length > IMPORT_MAX) throw new Error("modèle trop long");
	let o: unknown;
	try {
		o = JSON.parse(text.trim());
	} catch {
		throw new Error("modèle illisible");
	}
	if (typeof o !== "object" || o === null || Array.isArray(o)) throw new Error("modèle illisible");
	const r = o as Record<string, unknown>;
	if (r.wingpulse !== "modele" || r.v !== 1) throw new Error("ce n'est pas un modèle WingPulse");
	if (Object.keys(r).some((k) => !["wingpulse", "v", "name", "org", "squads"].includes(k))) throw new Error("modèle illisible");
	if (r.org !== null && r.org !== undefined && (typeof r.org !== "string" || !ORG.test(r.org))) throw new Error("modèle illisible");
	if (r.squads !== undefined && (!Array.isArray(r.squads) || cleanSquads(r.squads).length !== r.squads.length)) throw new Error("modèle illisible");
	const t = cleanTemplate(r);
	if (!t) throw new Error("nom de modèle invalide");
	return t;
}
