// SPDX-License-Identifier: MPL-2.0
// Ce que le plugin garde d'un lancement à l'autre : mon pseudo et mon rôle, l'adresse du dernier relais et le nom
// d'orga saisis pour créer un groupe, le choix des mises à jour, les réglages de l'overlay de stream, rien d'autre (ni lien, ni clé, ni pseudo d'allié). Fichier `memo.json` dans le dossier de données que l'appli donne au plugin
// (`SC_TELEMETRY_DATA_DIR`, seul dossier où il a le droit d'écrire). Fichier absent, illisible ou invalide : on repart de zéro.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type StreamSettings, STREAM_DEFAULTS, cleanStream } from "./overlay.ts";
import { type PreparedSquad, type Template, cleanSquads, cleanTemplates } from "./templates.ts";

export interface Memo {
	/** Escouades préparées (numéro 1 à 6, type, nom court), reprises à chaque création de groupe. */
	squads: PreparedSquad[];
	/** Modèles (orga + escouades) gardés sous un nom, 10 au plus. */
	templates: Template[];
	/** Mon pseudo et mon rôle (0 à 11), enregistrés à chaque « Enregistrer » ; `null` : jamais saisis. */
	nick: string | null;
	role: number | null;
	lastHost: string | null;
	/** Dernier nom d'orga saisi à la création d'un groupe (prérempli la fois suivante). */
	lastOrg: string | null;
	/** Vérification automatique des mises à jour (oui par défaut, comme dans l'appli). */
	updateAuto: boolean;
	/** Overlay de stream : allumé ou non, port fixe, retard, style, fond, échelle. */
	stream: StreamSettings;
}

/** Même forme qu'une adresse de relais acceptée par `core` (hôte, port facultatif). */
const HOST = /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/;
const ORG = /^[A-Za-z0-9_-]{1,12}$/;
const NICK = /^[A-Za-z0-9_-]{1,16}$/;
const okRole = (r: unknown): r is number => typeof r === "number" && Number.isInteger(r) && r >= 0 && r < 12;
const MAX_FILE = 32_768;

export const EMPTY_MEMO: Memo = { nick: null, role: null, lastHost: null, lastOrg: null, updateAuto: true, squads: [], templates: [], stream: { ...STREAM_DEFAULTS } };

export function readMemo(dir: string | undefined): Memo {
	if (!dir) return { ...EMPTY_MEMO };
	try {
		const raw = readFileSync(join(dir, "memo.json"), "utf8");
		if (raw.length > MAX_FILE) return { ...EMPTY_MEMO };
		const o = JSON.parse(raw) as { nick?: unknown; role?: unknown; lastHost?: unknown; lastOrg?: unknown; updateAuto?: unknown; squads?: unknown; templates?: unknown; stream?: unknown };
		return {
			nick: typeof o.nick === "string" && NICK.test(o.nick) ? o.nick : null,
			role: okRole(o.role) ? o.role : null,
			lastHost: typeof o.lastHost === "string" && HOST.test(o.lastHost) ? o.lastHost : null,
			lastOrg: typeof o.lastOrg === "string" && ORG.test(o.lastOrg) ? o.lastOrg : null,
			updateAuto: o.updateAuto !== false,
			squads: cleanSquads(o.squads),
			templates: cleanTemplates(o.templates),
			stream: cleanStream(o.stream),
		};
	} catch {
		return { ...EMPTY_MEMO };
	}
}

/** Écrit d'un coup (fichier temporaire puis renommage) ; un échec d'écriture ne bloque jamais le groupe. */
export function writeMemo(dir: string | undefined, memo: Memo): void {
	if (!dir) return;
	const lastHost = memo.lastHost !== null && HOST.test(memo.lastHost) ? memo.lastHost : null;
	const lastOrg = memo.lastOrg !== null && ORG.test(memo.lastOrg) ? memo.lastOrg : null;
	try {
		const tmp = join(dir, "memo.json.tmp");
		writeFileSync(tmp, JSON.stringify({ nick: memo.nick !== null && NICK.test(memo.nick) ? memo.nick : null, role: okRole(memo.role) ? memo.role : null, lastHost, lastOrg, updateAuto: memo.updateAuto !== false, squads: cleanSquads(memo.squads), templates: cleanTemplates(memo.templates), stream: cleanStream(memo.stream) }), "utf8");
		renameSync(tmp, join(dir, "memo.json"));
	} catch {
		/* dossier absent ou en lecture seule : l'adresse sera simplement redemandée */
	}
}
