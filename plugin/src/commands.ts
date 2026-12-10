// SPDX-License-Identifier: MPL-2.0
// Commandes de la page. Deux chemins, un seul code :
// - par l'appli (onglet 🧩 et tablette) : la page envoie `_sct/cmd`, l'appli vérifie la commande contre celles de
//   `plugin.json` et la remet au processus sur son flux (`page.command`) ; on répond par `self/reply` ;
// - en direct sur http://127.0.0.1:<port> (démo, appli sans hub) : la page locale reçoit le même `_sct/cmd`.
// Dans les deux cas, chaque paramètre est revalidé ici, puis encore par le moteur.

import type { GroupKind } from "@wingpulse/core";
import type { DisplayPrefs, GroupEngine } from "./engine.ts";

type Args = Record<string, unknown>;
const str = (a: Args, k: string, max = 400): string => {
	const v = a[k];
	if (typeof v !== "string" || v.length === 0 || v.length > max) throw new Error(`paramètre ${k} invalide`);
	return v;
};
const HEX16 = /^[0-9a-f]{16}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const id16 = (a: Args, k: string) => {
	const v = str(a, k, 16);
	if (!HEX16.test(v)) throw new Error(`paramètre ${k} invalide`);
	return v;
};
const id64 = (a: Args, k: string) => {
	const v = str(a, k, 64);
	if (!HEX64.test(v)) throw new Error(`paramètre ${k} invalide`);
	return v;
};
const kind = (a: Args) => {
	if (a.kind !== "medic" && a.kind !== "backup") throw new Error("paramètre kind invalide");
	return a.kind;
};

/**
 * Seules ces commandes existent. Noms au format de l'appli (`^[a-z][a-z0-9_.-]{0,39}$`) ; la même liste, avec le type
 * de chaque paramètre, est déclarée dans `plugin.json` (un test vérifie qu'elles concordent).
 */
const COMMANDS: Record<string, (e: GroupEngine, a: Args) => unknown> = {
	// État de la page. Dans l'onglet et sur la tablette, la page (cadre isolé, sans origine) ne peut lire que les
	// réponses de `_sct/cmd` : elle lit son état ici, une fois par seconde, en attendant le flux poussé de l'appli.
	view: (e) => e.view(),
	profile: (e, a) => e.setProfile({ nick: str(a, "nick", 16), role: a.role === undefined || a.role === null ? null : Number(a.role) }),
	overlay: (e, a) => e.setOverlayOk(a.ok === true),
	display: (e, a) => e.setDisplay({ theme: str(a, "theme", 8), lang: str(a, "lang", 8) } as DisplayPrefs),
	create: (e, a) => e.createGroup({ host: str(a, "host", 260), maxMembers: Number(a.maxMembers ?? 24), ...(a.org === undefined ? {} : { org: str(a, "org", 12) }), ...(a.backupTtl === undefined ? {} : { backupTtl: Number(a.backupTtl) }) }),
	join: (e, a) => e.joinGroup(str(a, "link", 300)),
	leave: (e) => e.leave(),
	request_medic: (e) => e.requestMedic(),
	cancel_medic: (e) => e.cancelMedic(),
	request_backup: (e) => e.requestBackup(),
	cancel_backup: (e) => e.cancelBackup(),
	answer: (e, a) => e.answer(kind(a), id16(a, "ally")),
	arrived: (e, a) => e.arrived(kind(a), id16(a, "ally")),
	unanswer: (e, a) => e.unanswer(kind(a)),
	resume: (e) => e.resume(),
	admit: (e, a) => e.admit(id64(a, "pub")),
	refuse: (e, a) => e.refuse(id64(a, "pub")),
	exclude: (e, a) => e.exclude(id16(a, "ally")),
	backup_ttl: (e, a) => e.setBackupTtl(Number(a.min)),
	update_check: async (e) => {
		if (!e.updates) throw new Error("mises à jour indisponibles");
		await e.updates.check();
	},
	update_auto: (e, a) => {
		if (!e.updates) throw new Error("mises à jour indisponibles");
		e.updates.setAuto(a.on === true);
	},
	org: (e, a) => e.setOrg(str(a, "name", 12)),
	squad: (e, a) => {
		const type = str(a, "type", 10);
		const index = Number(a.index);
		if (type === "none") return e.setSquad(index, null);
		const name = a.name === undefined ? "" : a.name;
		if (typeof name !== "string" || name.length > 12) throw new Error("paramètre name invalide");
		return e.setSquad(index, { kind: type as GroupKind, name });
	},
	assign: (e, a) => e.assignSquad(id16(a, "ally"), Number(a.squad)),
	// Ordre perso des cartes : identifiants séparés par des virgules (pas de liste dans les paramètres de l'appli).
	order: (e, a) => {
		const ids = str(a, "ids", 24 * 17).split(",");
		if (ids.length > 24 || !ids.every((x) => HEX16.test(x))) throw new Error("paramètre ids invalide");
		return e.setOrder(ids);
	},
	tpl_save: (e, a) => e.saveTemplate(str(a, "name", 20), a.org === undefined || a.org === null || a.org === "" ? null : str(a, "org", 12)),
	tpl_use: (e, a) => e.useTemplate(str(a, "name", 20)),
	tpl_delete: (e, a) => e.deleteTemplate(str(a, "name", 20)),
	tpl_import: (e, a) => e.importTemplate(str(a, "text", 2000)),
	// Overlay de stream : réglages revalidés par `mergeStream` (valeur fausse → refus, rien d'enregistré).
	stream: (e, a) => {
		if (!e.stream) throw new Error("overlay indisponible");
		return e.stream.set(a);
	},
};

export const COMMAND_NAMES: readonly string[] = Object.keys(COMMANDS);

export class UnknownCommand extends Error {}

/** Taille maximale d'un résultat : la réponse à l'appli (`self/reply`) ne dépasse pas 16 Kio. */
const MAX_RESULT = 15_000;

/**
 * Exécute une commande et rend son résultat (`null` sauf `view`). `UnknownCommand` si le nom n'existe pas ; sinon
 * l'erreur du moteur (texte fixe du code).
 */
export async function runCommand(engine: GroupEngine, command: unknown, args: unknown): Promise<unknown> {
	if (typeof command !== "string" || !Object.hasOwn(COMMANDS, command)) throw new UnknownCommand("commande inconnue");
	const a = args === undefined ? {} : args;
	if (typeof a !== "object" || a === null || Array.isArray(a)) throw new Error("paramètres invalides");
	const out = command === "view" ? COMMANDS.view!(engine, a as Args) : (await COMMANDS[command]!(engine, a as Args), null);
	if (out !== null && JSON.stringify(out).length > MAX_RESULT) throw new Error("état trop gros");
	return out;
}

/** Raison d'un échec renvoyée à la page : seulement nos propres messages, 200 caractères au plus. */
export const reasonOf = (e: unknown): string => [...String((e as Error)?.message ?? "échec")].slice(0, 200).join("");
