// SPDX-License-Identifier: MPL-2.0
// Langue des messages des outils : WINGPULSE_LANG (posée par l'installeur selon le choix du début), sinon le système.

/** @returns {"fr" | "en"} */
export function toolLang(env = process.env, locale = Intl.DateTimeFormat().resolvedOptions().locale) {
	if (env.WINGPULSE_LANG === "fr" || env.WINGPULSE_LANG === "en") return env.WINGPULSE_LANG;
	return locale.startsWith("fr") ? "fr" : "en";
}
