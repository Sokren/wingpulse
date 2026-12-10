// SPDX-License-Identifier: MPL-2.0
// Rejoue les vecteurs de docs/spec/vecteurs-v1.json (générés par tools/vecteurs/generer.mjs avec node:crypto) contre
// core/ (WebCrypto). Deux implémentations indépendantes doivent donner exactement les mêmes décisions et octets.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
	type KeyPair, type StateContent, ChefInbox, Member, Relay, buildState, decodeInvitation, dhKeyFromSeed,
	encodeInvitation, fingerprint, fromHex, hex, joinProof, memberId, readHeader, roomKeys, senderKey, signingKeyFromSeed,
} from "../src/index.ts";

interface Vec { id: string; desc: string; receiver_now: number; hex: string; expect: Record<string, unknown> }
interface RelayVec { id: string; at_ms: number; now?: number; kind: string; from: string; pub?: string; t?: number; proof?: string; sig?: string; hex?: string; got: Record<string, unknown> }
interface Json {
	inputs: { s: string; t0: number; chef: string; k_grp: Record<string, string>; expires: number };
	derived: { room_id: string; relay_auth: string; link: string; members: Record<string, { ed_seed: string; ed_pub: string; x_seed: string; x_pub: string; member_id: string; fingerprint: string }> };
	member_talia: Vec[];
	chef_hellos: Vec[];
	relay: RelayVec[];
}

const J = JSON.parse(readFileSync(new URL("../../docs/spec/vecteurs-v1.json", import.meta.url), "utf8")) as Json;

interface Who { ed: KeyPair; x: KeyPair }
const P: Record<string, Who> = {};
for (const [n, m] of Object.entries(J.derived.members)) P[n] = { ed: await signingKeyFromSeed(fromHex(m.ed_seed)), x: await dhKeyFromSeed(fromHex(m.x_seed)) };
const nameOf = (pub: Uint8Array): string => Object.entries(P).find(([, w]) => hex(w.ed.pub) === hex(pub))?.[0] ?? hex(pub).slice(0, 8);
const chef = P[J.inputs.chef]!;
const K: Record<number, Uint8Array> = Object.fromEntries(Object.entries(J.inputs.k_grp).map(([e, k]) => [Number(e), fromHex(k)]));

const LOCO = { seated: "assis", on_foot: "à pied", eva: "EVA", downed: "au sol" } as const;
function french(c: StateContent, fromChef: boolean): Record<string, unknown> {
	const ack = (a: StateContent["ackMedic"]) => (a ? { member_id: hex(a.target), req: a.req, done: !!a.done } : null);
	const GROUP = { group: "groupe", raid: "raid", squadron: "escadron" } as const;
	const announce = (a: StateContent["announce"]) =>
		!a ? null
		: a.type === "org" ? { type: "orga", name: a.name }
		: a.type === "squad" ? { type: "escouade", index: a.index, label: a.label ? { kind: GROUP[a.label.kind], name: a.label.name } : null }
		: { type: "rangement", squad: a.squad, member_id: hex(a.target) };
	return {
		health: c.health === null ? "non partagé" : c.health === 0 ? (c.locomotion === "downed" ? "0/5 au sol" : "0/5 mort") : `${c.health}/5`,
		locomotion: c.locomotion === null ? "non partagé" : LOCO[c.locomotion],
		presence: c.paused ? "pause" : "actif",
		role: c.role ?? "non déclaré",
		medic_request: c.medicReq || null,
		backup_request: c.backupReq || null,
		overlay_ok: c.overlayOk,
		ack_medic: ack(c.ackMedic),
		ack_backup: ack(c.ackBackup),
		nick: c.nick,
		squad: c.squad ?? 0,
		...(fromChef ? { backup_ttl_min: c.backupTtlMin, announce: announce(c.announce ?? null) } : {}),
	};
}

test("clés dérivées, identités et lien", async () => {
	const s = fromHex(J.inputs.s);
	const rk = await roomKeys(s);
	assert.equal(hex(rk.roomId), J.derived.room_id);
	assert.equal(hex(rk.relayAuth), J.derived.relay_auth);
	for (const [n, m] of Object.entries(J.derived.members)) {
		assert.equal(hex(P[n]!.ed.pub), m.ed_pub, `${n} ed`);
		assert.equal(hex(P[n]!.x.pub), m.x_pub, `${n} x`);
		assert.equal(hex(await memberId(P[n]!.ed.pub)), m.member_id);
		assert.equal(await fingerprint(P[n]!.ed.pub), m.fingerprint);
	}
	const inv = { host: "relay.example", s, chefEd: chef.ed.pub, chefX: chef.x.pub, expires: J.inputs.expires };
	assert.equal(encodeInvitation(inv), J.derived.link);
	const back = decodeInvitation(J.derived.link);
	assert.equal(hex(back.chefEd), hex(chef.ed.pub));
	assert.equal(back.expires, J.inputs.expires);
	assert.throws(() => decodeInvitation(J.derived.link + "a"));
	assert.throws(() => decodeInvitation(J.derived.link.replace("wingpulse://", "https://")));
});

test("client membre (Talia) : 81 messages dans l'ordre", async () => {
	const talia = new Member({ me: P.Talia!.ed, meX: P.Talia!.x, chefEd: chef.ed.pub, chefX: chef.x.pub });
	for (const v of J.member_talia) {
		const got = await talia.receive(fromHex(v.hex), v.receiver_now);
		const e = v.expect;
		const label = `${v.id} ${v.desc}`;
		if (e.result === "clé installée") {
			assert.deepEqual(got, { result: "cle_installee", epoch: e.epoch }, label);
			continue;
		}
		assert.equal(got.result, e.result, label);
		if (got.result === "ignore" || got.result === "non_conforme") {
			assert.equal(got.step, e.step, label);
			continue;
		}
		assert.equal(got.result, "accepte");
		if (got.result !== "accepte") continue;
		assert.equal(got.gap, e.gap, label);
		const fromChef = hex(got.senderPub) === hex(chef.ed.pub);
		assert.deepEqual(french(got.content, fromChef), e.fields, label);

		// Reconstruction : mêmes en-tête, nonce et contenu → exactement les mêmes 200 octets (Ed25519 est déterministe).
		const bytes = fromHex(v.hex);
		const h = readHeader(bytes);
		const signer = P[nameOf(h.senderPub)]!.ed;
		const rebuilt = await buildState({ signer, seq: h.seq, t: h.t, nonce: bytes.slice(44, 56) }, h.epoch, await senderKey(K[h.epoch]!, h.senderPub), got.content);
		assert.equal(hex(rebuilt), v.hex, `${label} (reconstruction)`);
	}
});

test("client chef : 7 présentations", async () => {
	const inbox = new ChefInbox(chef.x);
	for (const v of J.chef_hellos) {
		const got = await inbox.receive(fromHex(v.hex), v.receiver_now);
		const label = `${v.id} ${v.desc}`;
		assert.equal(got.result, v.expect.result, label);
		if (got.result === "accepte") {
			const f = v.expect.fields as { nick: string; role: number | string; fingerprint: string };
			assert.deepEqual({ nick: got.content.nick, role: got.content.role ?? "non déclaré", fingerprint: got.fingerprint }, f, label);
		} else if ("step" in got) assert.equal(got.step, v.expect.step, label);
	}
});

test("relais : 28 étapes, et l'exclue ne reçoit plus rien", async () => {
	const rk = await roomKeys(fromHex(J.inputs.s));
	const relay = new Relay({ roomId: rk.roomId, relayAuth: rk.relayAuth, chefEd: chef.ed.pub, expires: J.inputs.expires, maxMembers: 4 });
	const t0 = J.inputs.t0;
	let excluded = false;
	for (const r of J.relay) {
		const pub = P[r.from]!.ed.pub;
		const label = `${r.id}`;
		// Le relais de référence compte le temps en ms depuis T0 ; ici l'horloge est absolue.
		const nowMs = t0 * 1000 + r.at_ms;
		const got = r.kind === "jonction"
			? await relay.join(r.pub ? fromHex(r.pub) : pub, r.t!, fromHex(r.proof!), fromHex(r.sig!), r.now!)
			: await relay.receive(pub, fromHex(r.hex!), nowMs);
		const exp = r.got;
		assert.equal(got.action === "executer" ? "exécuter" : got.action, exp.action, label);
		if ("state" in exp) assert.equal("state" in got && got.state, exp.state, label);
		if ("code" in exp) assert.equal("code" in got && got.code, exp.code, label);
		if ("to" in got) {
			const to = got.to.map(nameOf);
			assert.deepEqual(to, exp.to, label);
			if (excluded) assert.ok(!to.includes("Iskra"), `${label} : Iskra reçoit encore des données`);
		}
		if (got.action === "executer" && got.op === "exclure" && nameOf(got.target) === "Iskra") excluded = true;
	}
	assert.ok(excluded, "l'exclusion d'Iskra a bien eu lieu");
	// Les preuves de jonction des vecteurs sont celles que calcule core/.
	const r1 = J.relay[0]!;
	assert.equal(hex(await joinProof(rk.relayAuth, rk.roomId, P[r1.from]!.ed.pub, r1.t!)), r1.proof);
});
