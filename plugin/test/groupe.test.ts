// SPDX-License-Identifier: MPL-2.0
// Un vrai groupe en local (architecture §7, test 4) : relais Node + 3 moteurs (chef, Talia, Iskra) par WebSocket.
// Trames réelles toutes les 3 s : ce test prend une vingtaine de secondes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type RelayServer, startRelayServer } from "../../relay/node/src/server.ts";
import { type EngineView, GroupEngine } from "../src/engine.ts";

async function until<T>(what: string, f: () => T | undefined | null | false, timeoutMs = 12_000): Promise<T> {
	const end = Date.now() + timeoutMs;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error(`délai dépassé : ${what}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}

const ally = (v: EngineView, nick: string) => v.allies.find((a) => a.nick === nick);

test("groupe réel : salle d'attente, admission, orga et escouades, au sol, renfort clos par « Je suis là », exclusion", { timeout: 90_000 }, async () => {
	const relay: RelayServer = await startRelayServer({ host: "127.0.0.1", port: 0 });
	const opts = { allowLoopbackPlaintext: true };
	const chef = new GroupEngine(opts);
	const talia = new GroupEngine(opts);
	const iskra = new GroupEngine(opts);
	try {
		chef.setProfile({ nick: "Vortex", role: 0 });
		chef.setSnapshot({ healthPercent: 100, locomotion: "seated", condition: "alive" });
		await chef.createGroup({ host: `127.0.0.1:${relay.port}`, maxMembers: 4, org: "Slipper-Star" });
		const link = chef.view().link!;
		assert.match(link, /^wingpulse:\/\/127\.0\.0\.1:\d+\/#[a-z2-7]+$/);

		for (const [e, nick] of [[talia, "Talia"], [iskra, "Iskra"]] as const) {
			e.setProfile({ nick, role: 5 });
			e.setSnapshot({ healthPercent: 80, locomotion: "on_foot", condition: "alive" });
			await e.joinGroup(link);
			await until(`${nick} en salle d'attente`, () => e.view().status === "attente");
			const p = await until(`${nick} vu par le chef`, () => chef.view().pending.find((x) => x.nick === nick));
			assert.equal(p.fingerprint, e.view().me.fingerprint, "le chef voit la même empreinte que le joueur");
			// En salle d'attente : rien du groupe n'est reçu.
			assert.equal(e.view().allies.length, 0);
			await chef.admit(p.id);
			await until(`${nick} admis`, () => e.view().status === "membre");
		}

		// Code du groupe : le même chez tous (même clé), et la trame telle que le relais la reçoit, sans le pseudo.
		const code1 = await until("code du chef", () => chef.view().proof.code);
		await until("même code chez Talia et Iskra", () => talia.view().proof.code === code1 && iskra.view().proof.code === code1);
		const frame = chef.view().proof.frame!;
		assert.equal(frame.length, 400, "200 octets");
		assert.ok(!frame.includes(Buffer.from("Vortex").toString("hex")), "pseudo absent de la trame");
		assert.equal(chef.view().proof.sent?.nick, "Vortex");

		// Orga et escouades (brouillon 5) : choisies par le chef, vues par les membres ; le chef range les joueurs.
		assert.throws(() => talia.setOrg("X"), /réservé au chef/);
		assert.throws(() => chef.setOrg("<b>"), /nom d'orga invalide/);
		await until("orga vue par Talia", () => talia.view().org === "Slipper-Star");
		const taliaId = talia.view().me.id!;
		assert.throws(() => chef.assignSquad(taliaId, 2), /escouade inconnue/);
		chef.setSquad(2, { kind: "raid", name: "Phoenix-2" });
		chef.assignSquad(taliaId, 2);
		chef.assignSquad(chef.view().me.id!, 2);
		await until("Talia rangée par le chef", () => talia.view().me.squad === 2);
		await until("escouade vue par Iskra", () => iskra.view().squads.find((q) => q.index === 2)?.name === "Phoenix-2");
		await until("Talia et le chef dans l'escouade 2 chez Iskra", () => ally(iskra.view(), "Talia")?.squad === 2 && ally(iskra.view(), "Vortex")?.squad === 2);
		assert.equal(ally(chef.view(), "Talia")?.squadWanted, 2);
		assert.equal(ally(iskra.view(), "Talia")?.squadWanted, null, "seul le chef voit le rangement voulu");
		// Supprimer l'escouade en sort ses membres.
		chef.setSquad(2, null);
		await until("escouade supprimée chez Talia", () => talia.view().me.squad === 0 && talia.view().squads.length === 0);
		chef.setOrg("Raclette");
		await until("orga renommée chez Iskra", () => iskra.view().org === "Raclette");

		// Talia tombe au sol : le chef et Iskra voient « au sol » et la santé à 0, pas « mort ».
		talia.setSnapshot({ healthPercent: 0, locomotion: "on_foot", condition: "downed" });
		const seen = await until("au sol vu par le chef", () => {
			const a = ally(chef.view(), "Talia");
			return a?.locomotion === "downed" && a;
		});
		assert.equal(seen.health, 0);
		await until("au sol vu par Iskra", () => ally(iskra.view(), "Talia")?.locomotion === "downed");

		// Talia demande du renfort, Iskra répond « J'arrive », le chef voit qui vient.
		talia.requestBackup();
		const tId = await until("renfort vu par Iskra", () => {
			const a = ally(iskra.view(), "Talia");
			return a?.backup && a.id;
		});
		iskra.answer("backup", tId);
		await until("Iskra en route vue par le chef", () => ally(chef.view(), "Talia")?.backup?.responders.includes("Iskra"));
		// Talia voit dans sa propre barre qui arrive.
		await until("Iskra en route vue par Talia", () => talia.view().me.backupResponders.includes("Iskra"));
		assert.deepEqual(talia.view().me.medicResponders, []);
		// « Je suis là » : seulement après avoir répondu ; la demande disparaît chez tous et Talia est prévenue.
		assert.throws(() => chef.arrived("backup", tId), /réponds d'abord/);
		iskra.arrived("backup", tId);
		assert.equal(ally(iskra.view(), "Talia")?.backup, null, "close tout de suite chez Iskra");
		await until("renfort clos chez Talia", () => !talia.view().me.backupReq);
		assert.equal(talia.view().me.closedBy?.nick, "Iskra");
		assert.equal(talia.view().me.closedBy?.kind, "backup");
		await until("renfort clos chez le chef", () => ally(chef.view(), "Talia")?.backup === null);
		await new Promise((r) => setTimeout(r, 4000)); // Talia répète encore son numéro le temps de recevoir : pas de retour
		assert.equal(ally(chef.view(), "Talia")?.backup, null);

		// Le chef exclut Iskra : elle est coupée, la clé passe à 2, Talia continue d'être lue.
		const iId = ally(chef.view(), "Iskra")!.id;
		await chef.exclude(iId);
		await until("Iskra exclue", () => iskra.view().status === "exclu");
		assert.equal(iskra.view().exclusion, "excluded", "code 4001 : exclue par le chef, pas une faute");
		assert.equal(chef.view().epoch, 2);
		await until("Talia passe à la clé 2", () => talia.view().epoch === 2);
		const code2 = await until("nouveau code chez le chef", () => chef.view().proof.code !== code1 && chef.view().proof.code);
		await until("nouveau code chez Talia", () => talia.view().proof.code === code2);
		talia.setSnapshot({ healthPercent: 60, locomotion: "on_foot", condition: "alive" });
		await until("Talia lue à l'époque 2", () => ally(chef.view(), "Talia")?.locomotion === "on_foot");
		assert.equal(ally(chef.view(), "Iskra"), undefined);
		// Talia quitte : elle revient à l'accueil et y reste (la fermeture de la liaison arrive après), puis rejoint.
		await talia.leave();
		await new Promise((r) => setTimeout(r, 500));
		assert.equal(talia.view().status, "hors_groupe");
		// Elle revient avec une nouvelle clé : salle d'attente, le chef la réaccepte.
		await talia.joinGroup(link);
		await until("Talia en salle d'attente", () => talia.view().status === "attente");
		const back = await until("Talia vue par le chef", () => chef.view().pending.find((x) => x.nick === "Talia"));
		await chef.admit(back.id);
		await until("Talia de retour", () => talia.view().status === "membre");
		// Le chef quitte et recrée un groupe.
		await chef.leave();
		await new Promise((r) => setTimeout(r, 500));
		assert.equal(chef.view().status, "hors_groupe");
		await chef.createGroup({ host: `127.0.0.1:${relay.port}`, maxMembers: 4, org: "Slipper-Star" });
		await until("nouveau groupe", () => chef.view().status === "membre");
	} finally {
		await Promise.all([chef.leave(), talia.leave(), iskra.leave()]);
		await relay.close();
	}
});
