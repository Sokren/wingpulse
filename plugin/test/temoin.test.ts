// SPDX-License-Identifier: MPL-2.0
// Relais témoin contre le relais local : rien de lisible ne passe par le relais, et un relais malveillant ne peut ni
// modifier ni rejouer une trame (voir `temoin.ts`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelayServer } from "../../relay/node/src/server.ts";
import { analyse, formatReport, runScenario, startTap } from "./temoin.ts";

test("relais témoin : ce que voit le relais, modification et rejeu", { timeout: 90_000 }, async () => {
	const relay = await startRelayServer({ host: "127.0.0.1", port: 0 });
	const tap = await startTap(`ws://127.0.0.1:${relay.port}`);
	try {
		const s = await runScenario(tap);
		const r = analyse(tap, s.secrets);
		const text = formatReport(tap, r, s);
		assert.deepEqual(r.leaks, [], text);
		assert.deepEqual(Object.keys(r.sizes), ["200"], text);
		assert.ok(r.entropyBits > r.randomBits - 0.1, text);
		assert.equal(r.repeatedCiphertexts, 0, text);
		assert.ok(r.forwardedUnchanged, text);
		assert.ok(s.tamper.altered >= 2, text);
		assert.equal(s.tamper.chefDuring, s.tamper.chefBefore, text);
		assert.notEqual(s.tamper.iskraSaw, s.tamper.chefBefore, text);
		assert.equal(s.tamper.chefAfter, s.tamper.iskraSaw, text);
		assert.equal(s.replay.chefAfter, s.replay.chefBefore, text);
		assert.doesNotMatch(text, /ÉCHEC/);
		// Contrôle du détecteur : une trame qui contiendrait un pseudo en clair serait bien signalée.
		const fake = new Uint8Array(200);
		fake.set(new TextEncoder().encode("Talia"), 60);
		tap.frames.push({ conn: 99, dir: "vers le relais", bytes: fake });
		assert.match(analyse(tap, s.secrets).leaks.join(), /Talia/);
	} finally {
		await tap.close();
		await relay.close();
	}
});
