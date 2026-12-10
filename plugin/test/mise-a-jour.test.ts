// SPDX-License-Identifier: MPL-2.0
// Mises à jour : version lue sur le relais (GET /v1/version), réponse lue strictement, rien téléchargé.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hex, signAnnouncement, signingKeyFromSeed, versionBody } from "@wingpulse/core";
import { startRelayServer } from "../../relay/node/src/server.ts";
import { GroupEngine } from "../src/engine.ts";
import { runCommand } from "../src/commands.ts";
import { UPDATE_PUBLIC_KEY } from "../src/update-key.ts";
import { UpdateChecker, compareVersions, fetchLatest, parseLatest, versionUrl } from "../src/update.ts";

const SHA = "ab".repeat(32);
const SIG = "cd".repeat(64);
const testKey = () => signingKeyFromSeed(Uint8Array.from({ length: 32 }, (_, i) => i + 9));

test("versions : comparaison et lecture stricte (version, empreinte et signature obligatoires)", () => {
	assert.ok(compareVersions("0.2.0", "0.1.9") > 0);
	assert.ok(compareVersions("0.1.0", "0.10.0") < 0);
	assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
	assert.deepEqual(parseLatest(`{"version":"0.2.0","sha256":"${SHA}","sig":"${SIG}"}`), { version: "0.2.0", sha256: SHA, sig: SIG });
	for (const bad of [
		"[]",
		"{}",
		`{"version":"0.2.0"}`, // plus d'annonce sans empreinte ni signature
		`{"version":"0.2.0","sha256":"${SHA}"}`,
		`{"version":"0.2","sha256":"${SHA}","sig":"${SIG}"}`,
		`{"version":"0.2.0-beta","sha256":"${SHA}","sig":"${SIG}"}`,
		`{"version":"<b>1</b>","sha256":"${SHA}","sig":"${SIG}"}`,
		`{"version":"0.2.0","sha256":"xyz","sig":"${SIG}"}`,
		`{"version":"0.2.0","sha256":"${SHA}","sig":"ab"}`,
		`{"version":"0.2.0","sha256":"${SHA}","sig":"${SIG}","notes":"clique ici"}`, // aucun texte libre, aucun lien
		`{"version":"0.2.0","sha256":"${SHA}","sig":"${SIG}","url":"https://piege.example"}`,
		`{"version":"0.2.0","sha256":"${"a".repeat(600)}","sig":"${SIG}"}`,
	]) assert.throws(() => parseLatest(bad), Error, bad.slice(0, 40));
	assert.equal(versionUrl("relais.example.org"), "https://relais.example.org/v1/version");
	assert.equal(versionUrl("127.0.0.1:8787"), "http://127.0.0.1:8787/v1/version");
	assert.throws(() => versionUrl("a/b"));
});

test("clé publique de l'auteur : 32 octets en hexa, pas une clé vide", () => {
	assert.match(UPDATE_PUBLIC_KEY, /^[0-9a-f]{64}$/);
	assert.notEqual(UPDATE_PUBLIC_KEY, "0".repeat(64));
});

test("relais Node : /v1/version signée ; le plugin vérifie la signature avant de croire l'annonce", { timeout: 10_000 }, async () => {
	const key = await testKey();
	const other = await signingKeyFromSeed(new Uint8Array(32).fill(5));
	const sig = await signAnnouncement(key, "0.3.1", SHA);
	const off = await startRelayServer({ host: "127.0.0.1", port: 0 });
	const on = await startRelayServer({ host: "127.0.0.1", port: 0, latest: { version: "0.3.1", sha256: SHA, sig } });
	const forged = await startRelayServer({ host: "127.0.0.1", port: 0, latest: { version: "0.3.1", sha256: SHA, sig: await signAnnouncement(other, "0.3.1", SHA) } });
	try {
		assert.equal((await fetch(`http://127.0.0.1:${off.port}/v1/version`)).status, 404);
		await assert.rejects(fetchLatest(`127.0.0.1:${off.port}`, fetch, key.pub));
		assert.deepEqual(await fetchLatest(`127.0.0.1:${on.port}`, fetch, key.pub), { version: "0.3.1", sha256: SHA });
		await assert.rejects(fetchLatest(`127.0.0.1:${forged.port}`, fetch, key.pub), /signature/, "signée par une autre clé");
		await assert.rejects(fetchLatest(`127.0.0.1:${on.port}`), /signature/, "clé de l'auteur par défaut : la clé de test ne passe pas");
		assert.equal((await fetch(`http://127.0.0.1:${on.port}/v1/version?x=1`)).status, 404);
		await assert.rejects(startRelayServer({ host: "127.0.0.1", port: 0, latest: { version: "0.3.1", sha256: SHA, sig: "" } }), /version annoncée invalide/);
		assert.equal(versionBody("0.3.1", SHA, sig), JSON.stringify({ version: "0.3.1", sha256: SHA, sig }));
	} finally {
		await off.close();
		await on.close();
		await forged.close();
	}
});

test("vérificateur : la clé publique peut être donnée (banc d'essai)", async () => {
	const key = await testKey();
	const sig = await signAnnouncement(key, "0.9.0", SHA);
	const relay = await startRelayServer({ host: "127.0.0.1", port: 0, latest: { version: "0.9.0", sha256: SHA, sig } });
	try {
		const u = new UpdateChecker({ current: "0.1.0", host: () => `127.0.0.1:${relay.port}`, auto: false, publicKey: hex(key.pub) });
		assert.equal((await u.check()).status, "available");
		const strict = new UpdateChecker({ current: "0.1.0", host: () => `127.0.0.1:${relay.port}`, auto: false });
		assert.equal((await strict.check()).status, "error", "sans clé donnée : celle de l'auteur, qui refuse");
	} finally {
		await relay.close();
	}
});

test("vérificateur : disponible, à jour, sans relais, erreur qui garde la dernière réponse", async () => {
	let host: string | null = null;
	let answer: () => Promise<{ version: string; sha256: string }> = async () => ({ version: "0.2.0", sha256: SHA });
	const autos: boolean[] = [];
	const u = new UpdateChecker({ current: "0.1.0", host: () => host, auto: true, onAuto: (on) => autos.push(on), latest: () => answer(), now: () => 1000 });
	assert.equal(u.state.status, "unknown");
	assert.equal((await u.check()).status, "no_relay");
	host = "relais.example.org";
	const s = await u.check();
	assert.deepEqual(s, { current: "0.1.0", auto: true, status: "available", latest: "0.2.0", sha256: SHA, host, checkedAt: 1000 });
	answer = async () => {
		throw new Error("hors ligne");
	};
	assert.equal((await u.check()).status, "available", "échec : la dernière réponse est gardée");
	answer = async () => ({ version: "0.1.0", sha256: SHA });
	assert.equal((await u.check()).status, "up_to_date");
	u.setAuto(false);
	assert.deepEqual(autos, [false]);
	assert.equal(u.state.auto, false);
	u.stop();

	const fresh = new UpdateChecker({ current: "0.1.0", host: () => "x.example", auto: false, latest: async () => Promise.reject(new Error("non")) });
	assert.equal((await fresh.check()).status, "error");
});

test("commandes : update_check et update_auto passent par le moteur ; vue avec l'état", async () => {
	const e = new GroupEngine();
	assert.equal(e.view().update, null);
	await assert.rejects(runCommand(e, "update_check", {}), /indisponibles/);
	const u = new UpdateChecker({ current: "0.1.0", host: () => e.knownHost ?? "relais.example.org", auto: false, latest: async () => ({ version: "0.2.0", sha256: SHA }) });
	e.setUpdates(u);
	await runCommand(e, "update_check", {});
	assert.equal(e.view().update?.status, "available");
	await runCommand(e, "update_auto", { on: true });
	assert.equal(e.view().update?.auto, true);
	u.stop();
});
