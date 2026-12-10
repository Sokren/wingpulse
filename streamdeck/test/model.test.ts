// SPDX-License-Identifier: MPL-2.0
// Touches et molettes, selon le design.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DialNav, IDLE_MS, LONG_PRESS_MS, type Received, type SdRequest, type SdStatus, dialList, holdFill, keyFace, keyHoldable, keyPress, presenceFace, presencePress } from "../src/model.ts";

const A = "aaaaaaaaaaaaaaaa", B = "bbbbbbbbbbbbbbbb", C = "cccccccccccccccc";
const req = (id: string, kind: SdRequest["kind"], nick: string, ageMs: number, extra: Partial<SdRequest> = {}): SdRequest => ({ id, kind, nick, squad: null, ageMs, responders: 0, ...extra });

function status(over: Partial<SdStatus> = {}): SdStatus {
	return { v: 1, group: "membre", paused: false, my: { medic: null, backup: null, closed: null }, answering: { medic: null, backup: null }, reqs: [], ...over };
}
const rec = (s: Partial<SdStatus> = {}, at = 0): Received => ({ status: status(s), at });

test("touche médecin : repos, demandé avec la durée qui avance, qui arrive, close 20 s", () => {
	assert.deepEqual(keyFace("medic", "ok", rec(), 0, "fr"), { tone: "idle", icon: "kit", line1: "Médecin", line2: "appuyer" });
	const asked = rec({ my: { medic: { ageMs: 5000, responders: [] }, backup: null, closed: null } }, 1000);
	assert.deepEqual(keyFace("medic", "ok", asked, 3000, "fr"), { tone: "medic", icon: "kit", line1: "00:07", line2: "personne" });
	const coming = rec({ my: { medic: { ageMs: 0, responders: ["Lyra", "Ivo"] }, backup: null, closed: null } });
	assert.equal(keyFace("medic", "ok", coming, 0, "fr").line2, "Lyra +1");
	const closed = rec({ my: { medic: null, backup: null, closed: { kind: "medic", nick: "Lyra" } } });
	assert.deepEqual(keyFace("medic", "ok", closed, 0, "fr"), { tone: "ok", icon: null, line1: "✓ Lyra", line2: "t'a soigné" });
	assert.equal(keyFace("backup", "ok", closed, 0, "fr").tone, "idle", "la clôture d'un médecin ne touche pas le renfort");
});

test("touche renfort : la demande d'un allié ne la change jamais", () => {
	const r = rec({ reqs: [req(A, "backup", "Lyra", 1000)] });
	assert.equal(keyFace("backup", "ok", r, 0, "fr").tone, "idle");
	assert.equal(keyFace("medic", "ok", r, 0, "fr").tone, "idle");
});

test("touches : appui = demander, second appui = rien, appui long = annuler", () => {
	assert.deepEqual(keyPress("medic", rec(), false), { command: "request_medic" });
	const asked = rec({ my: { medic: { ageMs: 0, responders: [] }, backup: null, closed: null } });
	assert.equal(keyPress("medic", asked, false), null);
	assert.deepEqual(keyPress("medic", asked, true), { command: "cancel_medic" });
	assert.equal(keyPress("medic", rec(), true), null);
	assert.deepEqual(keyPress("backup", rec(), false), { command: "request_backup" });
	assert.equal(keyPress("medic", rec({ group: "attente" }), false), null, "hors groupe : rien");
});

test("liaison et groupe : textes des touches", () => {
	assert.equal(keyFace("medic", "token", null, 0, "fr").line2, "Jeton ?");
	assert.equal(keyFace("medic", "badtoken", null, 0, "fr").line2, "Jeton refusé");
	assert.equal(keyFace("medic", "app", null, 0, "fr").line2, "Appli ?");
	assert.equal(keyFace("medic", "plugin", null, 0, "en").line2, "WingPulse?");
	assert.equal(keyFace("medic", "ok", rec({ group: "hors_groupe" }), 0, "fr").line2, "Hors groupe");
	assert.equal(keyFace("medic", "ok", rec({ group: "attente" }), 0, "fr").tone, "off");
});

test("présence : en pause, l'appui reprend ; sinon rien", () => {
	assert.equal(presenceFace("ok", rec({ paused: true }), "fr").tone, "paused");
	assert.deepEqual(presencePress(rec({ paused: true })), { command: "resume" });
	assert.equal(presencePress(rec()), null);
	assert.equal(presenceFace("ok", rec(), "fr").line1, "Présent");
});

test("molette : résumé avec les nombres, selon le réglage", () => {
	const r = rec({ reqs: [req(A, "medic", "Lyra", 1), req(B, "medic", "Ivo", 2), req(C, "backup", "Maru", 3)] });
	const both = new DialNav("both").face("ok", r, 0, "fr");
	assert.deepEqual(both, { type: "summary", title: "Demandes", medic: 2, backup: 1, none: "aucune", waiting: "en attente" });
	assert.deepEqual(new DialNav("medic").face("ok", r, 0, "fr"), { ...both, title: "Médecin", backup: null });
	assert.deepEqual(new DialNav("backup").face("ok", r, 0, "fr"), { ...both, title: "Renfort", medic: null });
	assert.equal((new DialNav("both").face("ok", rec(), 0, "fr") as { medic: number }).medic, 0);
});

test("molette : liste médecin d'abord, la plus ancienne en tête ; tourner boucle", () => {
	const r = rec({ reqs: [req(C, "backup", "Maru", 9000), req(A, "medic", "Lyra", 1000), req(B, "medic", "Ivo", 5000)] });
	assert.deepEqual(dialList("both", r).map((x) => x.nick), ["Ivo", "Lyra", "Maru"]);
	const d = new DialNav("both");
	d.turn(1, r, 0);
	assert.equal((d.face("ok", r, 0, "fr") as { nick: string }).nick, "Ivo");
	d.turn(-1, r, 0);
	assert.equal((d.face("ok", r, 0, "fr") as { nick: string }).nick, "Maru");
	assert.equal((d.face("ok", r, 0, "fr") as { pos: string }).pos, "3/3");
});

test("molette : J'y vais, la demande reste tenue après 8 s, puis Soigné", () => {
	const base = { reqs: [req(A, "medic", "Lyra", 1000, { squad: "Alpha" }), req(B, "medic", "Ivo", 500)] };
	const d = new DialNav("medic");
	d.turn(1, rec(base), 0);
	assert.deepEqual(d.press(rec(base), 100), { command: "answer", args: { kind: "medic", ally: A } });
	const going = rec({ ...base, answering: { medic: A, backup: null } });
	const f = d.face("ok", going, 100, "fr") as { action: string; detail: string; mine: boolean };
	assert.equal(f.mine, true);
	assert.equal(f.action, "✓ Soigné ?");
	assert.match(f.detail, /^Alpha · 00:01 · tu y vas$/);
	d.turn(1, going, 200); // je regarde Ivo
	d.tick(going, 200 + IDLE_MS);
	assert.equal((d.face("ok", going, 0, "fr") as { nick: string }).nick, "Lyra", "revenue sur la demande tenue");
	assert.deepEqual(d.press(going, 9000), { command: "arrived", args: { kind: "medic", ally: A } });
	const done = rec({ reqs: [req(B, "medic", "Ivo", 500)] });
	d.tick(done, 9000 + IDLE_MS);
	assert.equal(d.face("ok", done, 0, "fr").type, "summary");
});

test("molette : simple défilement → retour au résumé après 8 s", () => {
	const r = rec({ reqs: [req(A, "backup", "Lyra", 1)] });
	const d = new DialNav("both");
	d.turn(1, r, 0);
	d.tick(r, IDLE_MS - 1);
	assert.equal(d.face("ok", r, 0, "fr").type, "item");
	d.tick(r, IDLE_MS);
	assert.equal(d.face("ok", r, 0, "fr").type, "summary");
});

test("molette : appui long = je n'y vais plus ; seulement sur ma réponse", () => {
	const r = rec({ reqs: [req(A, "backup", "Lyra", 1)], answering: { medic: null, backup: A } });
	const d = new DialNav("backup");
	d.turn(1, r, 0);
	assert.equal((d.face("ok", r, 0, "fr") as { action: string }).action, "Je suis là ?");
	assert.deepEqual(d.longPress(r, 0), { command: "unanswer", args: { kind: "backup" } });
	const other = rec({ reqs: [req(A, "backup", "Lyra", 1)] });
	assert.equal(d.longPress(other, 0), null);
});

test("molette : la demande tenue disparaît (annulée ailleurs) → résumé, plus de verrou", () => {
	const r = rec({ reqs: [req(A, "medic", "Lyra", 1)] });
	const d = new DialNav("both");
	d.turn(1, r, 0);
	d.press(r, 0);
	const gone = rec({ reqs: [] });
	d.tick(gone, 100);
	assert.equal(d.face("ok", gone, 0, "fr").type, "summary");
	assert.equal(d.lock, null);
});

test("molette : premier appui sur le résumé montre la première demande ; hors groupe rien", () => {
	const r = rec({ reqs: [req(A, "medic", "Lyra", 1)] });
	const d = new DialNav("both");
	assert.equal(d.press(r, 0), null);
	assert.equal(d.face("ok", r, 0, "fr").type, "item");
	assert.equal(new DialNav("both").face("app", null, 0, "fr").type, "off");
});

test("barre d'annulation : seulement si l'appui long fait quelque chose", () => {
	const asked = rec({ my: { medic: { ageMs: 0, responders: [] }, backup: null, closed: null } });
	assert.equal(keyHoldable("medic", asked), true);
	assert.equal(keyHoldable("backup", asked), false, "pas de demande de renfort : rien à annuler");
	assert.equal(keyHoldable("medic", rec()), false);
	assert.equal(keyHoldable("medic", null), false);
	const r = rec({ reqs: [req(A, "backup", "Lyra", 1)], answering: { medic: null, backup: A } });
	const d = new DialNav("backup");
	assert.equal(d.holdable(r), false, "résumé : rien à lâcher");
	d.turn(1, r, 0);
	assert.equal(d.holdable(r), true);
	assert.equal(d.holdable(rec({ reqs: [req(A, "backup", "Lyra", 1)] })), false, "pas ma réponse");
});

test("barre d'annulation : se remplit de 0 à 1 pendant l'appui long, en au moins une seconde", () => {
	assert.ok(LONG_PRESS_MS >= 1000, "assez long pour voir la barre");
	assert.equal(holdFill(0), 0);
	assert.equal(holdFill(LONG_PRESS_MS / 2), 0.5);
	assert.equal(holdFill(LONG_PRESS_MS * 3), 1);
	assert.equal(holdFill(-5), 0);
});
