// SPDX-License-Identifier: MPL-2.0
// Le plugin vérifie lui-même qu'il n'a pas plus de droits que demandé (architecture §8).

/** Droits demandés dans plugin.json : rien de plus n'est accepté. */
export const ALLOWED_RIGHTS = new Set(["read.character", "read.events"]);

/** `null` si les droits sont acceptables, sinon la raison du refus. */
export function checkAccess(me: unknown): string | null {
	if (typeof me !== "object" || me === null) return "réponse de l'appli illisible";
	const m = me as { kind?: unknown; level?: unknown; can?: unknown };
	if (m.kind !== "plugin") return "ce programme doit être lancé par l'appli, comme plugin";
	if (m.level !== "read") return `niveau d'accès « ${String(m.level)} » : seul « read » est accepté`;
	if (typeof m.can !== "object" || m.can === null) return "droits illisibles";
	const can = m.can as Record<string, unknown>;
	for (const r of ALLOWED_RIGHTS) if (can[r] !== true) return `droit manquant : ${r}`;
	const extra = Object.entries(can).filter(([k, v]) => v === true && !ALLOWED_RIGHTS.has(k)).map(([k]) => k);
	if (extra.length) return `droits en trop, refusés par prudence : ${extra.join(", ")}`;
	return null;
}
