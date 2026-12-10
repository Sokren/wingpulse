// SPDX-License-Identifier: MPL-2.0
// Annonce de mise à jour signée par l'auteur, que le relais transmet aux plugins (/v1/version). Ordre :
//   1. les trois valeurs LATEST_VERSION / LATEST_SHA256 / LATEST_SIG (notes de version, GitHub Actions) ;
//   2. docs/releases/latest.json : celle de la dernière Release, dans le dépôt et dans chaque zip de Release.
// Le relais ne vérifie pas la signature : le plugin le fait, et refuse toute annonce qu'il n'a pas signée.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const LATEST_FILE = "docs/releases/latest.json";

/** @returns {{ version: string, sha256: string, sig: string, from: string } | null} ; lève une erreur si elle est mal formée. */
export function readAnnouncement(root, env = process.env) {
	let a;
	let from;
	if (env.LATEST_SIG) {
		a = { version: env.LATEST_VERSION ?? "", sha256: env.LATEST_SHA256 ?? "", sig: env.LATEST_SIG };
		from = "LATEST_*";
	} else if (existsSync(join(root, LATEST_FILE))) {
		a = JSON.parse(readFileSync(join(root, LATEST_FILE), "utf8"));
		from = LATEST_FILE;
	} else return null;
	const ok =
		typeof a?.version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(a.version) &&
		typeof a.sha256 === "string" && /^[0-9a-f]{64}$/i.test(a.sha256) &&
		typeof a.sig === "string" && /^[0-9a-f]{128}$/i.test(a.sig);
	if (!ok) throw new Error(`Annonce mal formée / malformed announcement (${from}) : version, sha256, sig.`);
	return { version: a.version, sha256: a.sha256.toLowerCase(), sig: a.sig.toLowerCase(), from };
}
