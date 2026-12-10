// SPDX-License-Identifier: MPL-2.0
// Ordre perso des cartes (glisser-déposer) : gardé en mémoire par le plugin le temps du groupe (les identifiants des
// alliés changent à chaque groupe), jamais écrit sur le disque ni envoyé sur le réseau, oublié au départ.

import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../src/commands.ts";
import { GroupEngine } from "../src/engine.ts";

const A = "aaaaaaaaaaaaaaaa", B = "bbbbbbbbbbbbbbbb", C = "0123456789abcdef";

test("ordre perso : la page l'envoie, la vue le rend tel quel (doublons retirés)", async () => {
	const e = new GroupEngine();
	assert.deepEqual(e.view().order, []);
	await runCommand(e, "order", { ids: [B, A, C, A].join(",") });
	assert.deepEqual(e.view().order, [B, A, C]);
	await runCommand(e, "order", { ids: A });
	assert.deepEqual(e.view().order, [A]);
});

test("ordre perso : identifiants revalidés (16 hexa, 24 au plus) ; refusé = ordre inchangé", async () => {
	const e = new GroupEngine();
	await runCommand(e, "order", { ids: [A, B].join(",") });
	await assert.rejects(runCommand(e, "order", { ids: A + ",<b>x</b>" }), /paramètre ids invalide/);
	await assert.rejects(runCommand(e, "order", { ids: "" }), /paramètre ids invalide/);
	const many = Array.from({ length: 25 }, (_, i) => i.toString(16).padStart(16, "0")).join(",");
	await assert.rejects(runCommand(e, "order", { ids: many }), /paramètre ids invalide/);
	assert.deepEqual(e.view().order, [A, B]);
});

test("ordre perso : oublié en quittant le groupe", async () => {
	const e = new GroupEngine();
	await runCommand(e, "order", { ids: [A, B].join(",") });
	await e.leave();
	assert.deepEqual(e.view().order, []);
});
