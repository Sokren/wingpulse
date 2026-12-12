// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { MEDIC_REQUEST_TTL_MS, PAUSE_AFTER_MS, Presence, healthTier, medicRequestExpired, vitalsFrom } from "../src/index.ts";

test("paliers de santé : seuils (spec §5.1)", () => {
	const cases: [number, number][] = [[0, 0], [-5, 0], [0.1, 1], [20, 1], [20.1, 2], [40, 2], [40.5, 3], [60, 3], [61, 4], [80, 4], [80.1, 5], [100, 5], [130, 5]];
	for (const [p, t] of cases) assert.equal(healthTier(p, null), t, `${p} %`);
});

test("hystérésis : baisse immédiate, hausse 3 points au-dessus du seuil", () => {
	assert.equal(healthTier(39, 3), 2); // baisse tout de suite
	assert.equal(healthTier(42, 2), 2); // 42 : pas assez au-dessus de 40
	assert.equal(healthTier(43, 2), 2); // « plus de 43 % »
	assert.equal(healthTier(43.5, 2), 3);
	assert.equal(healthTier(100, 1), 5); // grande remontée : directement au palier mérité
	assert.equal(healthTier(62, 3), 3); // 62 : pas assez au-dessus de 60
	assert.equal(healthTier(0, 4), 0); // mort tout de suite
	assert.equal(healthTier(21, 0), 2); // sortie de la mort tout de suite, sans hystérésis
});

test("condition de l'appli : au sol et mort", () => {
	// Au sol, la santé est forcément à 0, même si le pourcentage n'est pas encore tombé.
	assert.deepEqual(vitalsFrom({ healthPercent: 15, locomotion: "on_foot", condition: "downed" }, null), { health: 0, locomotion: "downed" });
	assert.deepEqual(vitalsFrom({ healthPercent: 0, locomotion: "on_foot", condition: "downed" }, 1), { health: 0, locomotion: "downed" });
	// Santé à 0 sans ACTOR_DEAD : au sol (le jeu n'envoie pas toujours ACTOR_DOWNED).
	assert.deepEqual(vitalsFrom({ healthPercent: 0, locomotion: "on_foot", condition: "alive" }, 2), { health: 0, locomotion: "downed" });
	assert.deepEqual(vitalsFrom({ healthPercent: 0, locomotion: "on_foot", condition: "unknown" }, 2), { health: 0, locomotion: "downed" });
	// Mort : santé 0, jamais au sol.
	assert.deepEqual(vitalsFrom({ healthPercent: 0, locomotion: "on_foot", condition: "dead" }, 0), { health: 0, locomotion: "on_foot" });
	// Appli < 1.15.0 (sans condition) : santé 0 = mort.
	assert.deepEqual(vitalsFrom({ healthPercent: 0, locomotion: "on_foot" }, 2), { health: 0, locomotion: "on_foot" });
	// Au sol, santé non partagée : la posture seule.
	assert.deepEqual(vitalsFrom({ healthPercent: null, locomotion: "on_foot", condition: "downed" }, null), { health: null, locomotion: "downed" });
	assert.deepEqual(vitalsFrom({ healthPercent: 30, locomotion: "seated", condition: "dead" }, 2), { health: 0, locomotion: "seated" });
	assert.deepEqual(vitalsFrom({ healthPercent: 70, locomotion: "eva", condition: "alive" }, null), { health: 4, locomotion: "eva" });
	assert.deepEqual(vitalsFrom({ healthPercent: null, locomotion: "unknown" }, null), { health: null, locomotion: null });
});

test("pause après 10 min sans variation, reprise par geste seulement, « au sol » et la mort restent visibles", () => {
	const pr = new Presence(0);
	const v = { health: 4, locomotion: "seated" as const };
	assert.equal(pr.apply(v, 0).paused, false);
	assert.equal(pr.apply(v, PAUSE_AFTER_MS - 1).paused, false);
	assert.deepEqual(pr.apply(v, PAUSE_AFTER_MS), { health: null, locomotion: null, paused: true });
	// une variation ne suffit pas à reprendre
	assert.equal(pr.apply({ health: 3, locomotion: "seated" }, PAUSE_AFTER_MS + 3000).paused, true);
	// la mort reste visible en pause
	assert.deepEqual(pr.apply({ health: 0, locomotion: "seated" }, PAUSE_AFTER_MS + 6000), { health: 0, locomotion: null, paused: true });
	// « au sol » aussi : sinon santé 0 sans posture se lirait « mort »
	assert.deepEqual(pr.apply({ health: 0, locomotion: "downed" }, PAUSE_AFTER_MS + 7000), { health: 0, locomotion: "downed", paused: true });
	pr.resume(PAUSE_AFTER_MS + 9000);
	assert.equal(pr.apply(v, PAUSE_AFTER_MS + 9000).paused, false);
});

test("pause : un changement de posture la lève, sauf vers « au sol » (arbitrage 19)", () => {
	const pr = new Presence(0);
	const v = { health: 4, locomotion: "seated" as const };
	pr.apply(v, 0);
	assert.equal(pr.apply(v, PAUSE_AFTER_MS).paused, true);
	// une variation de santé seule ne suffit pas
	assert.equal(pr.apply({ health: 3, locomotion: "seated" }, PAUSE_AFTER_MS + 3000).paused, true);
	// vers « au sol » : la pause reste (un corps abandonné ne relance pas le partage)
	assert.equal(pr.apply({ health: 0, locomotion: "downed" }, PAUSE_AFTER_MS + 6000).paused, true);
	// relevé, à pied : le joueur bouge, le partage reprend
	assert.deepEqual(pr.apply({ health: 3, locomotion: "on_foot" }, PAUSE_AFTER_MS + 9000), { health: 3, locomotion: "on_foot", paused: false });
	// et le délai repart de ce moment
	assert.equal(pr.apply({ health: 3, locomotion: "on_foot" }, PAUSE_AFTER_MS + 9000 + PAUSE_AFTER_MS - 1).paused, false);
});

test("pause : jamais tant qu'une demande est ouverte (arbitrage 19)", () => {
	const pr = new Presence(0);
	const v = { health: 2, locomotion: "on_foot" as const };
	pr.apply(v, 0, true);
	assert.equal(pr.apply(v, 3 * PAUSE_AFTER_MS, true).paused, false);
	// la demande close, le délai repart de la clôture
	assert.equal(pr.apply(v, 3 * PAUSE_AFTER_MS + 3000).paused, false);
	assert.equal(pr.apply(v, 3 * PAUSE_AFTER_MS + 3000 + PAUSE_AFTER_MS).paused, true);
	// déjà en pause : ouvrir une demande la lève
	assert.deepEqual(pr.apply(v, 5 * PAUSE_AFTER_MS, true), { ...v, paused: false });
});

test("demande de médecin : expire au bout de 30 min (arbitrage 19)", () => {
	assert.equal(MEDIC_REQUEST_TTL_MS, 30 * 60_000);
	assert.equal(medicRequestExpired(1000, 1000 + MEDIC_REQUEST_TTL_MS - 1), false);
	assert.equal(medicRequestExpired(1000, 1000 + MEDIC_REQUEST_TTL_MS), true);
});
