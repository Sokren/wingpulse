#!/usr/bin/env node
// Génère les vecteurs de test du protocole v1, brouillon 5 (docs/spec/protocole-v1.md), et les vérifie avec un
// client membre, un client chef et un relais de référence écrits d'après la spec. Aucun accès réseau, aucune
// dépendance : node:crypto seulement.
// Usage : node tools/vecteurs/generer.mjs  → écrit docs/spec/vecteurs-v1.json et docs/spec/vecteurs-v1.md
import {
	createHash, createHmac, hkdfSync, createCipheriv, createDecipheriv, createPrivateKey, createPublicKey,
	diffieHellman, sign, verify, timingSafeEqual,
} from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "spec");

// ---------- outils ----------
const hex = (b) => Buffer.from(b).toString("hex");
const cat = (a) => Buffer.concat(a);
const fill = (n, v) => Buffer.alloc(n, v);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const utf8 = (s) => Buffer.from(s, "utf8");
const isZero = (b) => b.every((x) => x === 0);
const hkdf = (ikm, info, len) => Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), info, len));
const sha256 = (b) => createHash("sha256").update(b).digest();
function base32(buf) { // RFC 4648, minuscules, sans « = »
	const A = "abcdefghijklmnopqrstuvwxyz234567";
	let bits = 0, val = 0, out = "";
	for (const x of buf) { val = ((val << 8) | x) & 0xffff; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } }
	if (bits > 0) out += A[(val << (5 - bits)) & 31];
	return out;
}

const DER = {
	edPriv: Buffer.from("302e020100300506032b657004220420", "hex"), edPub: Buffer.from("302a300506032b6570032100", "hex"),
	xPriv: Buffer.from("302e020100300506032b656e04220420", "hex"), xPub: Buffer.from("302a300506032b656e032100", "hex"),
};
function pair(seed, kind) {
	const priv = createPrivateKey({ key: cat([DER[kind + "Priv"], seed]), format: "der", type: "pkcs8" });
	const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
	return { seed, priv, pub: Buffer.from(spki.subarray(spki.length - 32)) };
}
const edKey = (pub) => createPublicKey({ key: cat([DER.edPub, pub]), format: "der", type: "spki" });
const xKey = (pub) => createPublicKey({ key: cat([DER.xPub, pub]), format: "der", type: "spki" });
const dh = (priv, pub) => diffieHellman({ privateKey: priv, publicKey: xKey(pub) });
function gcmEnc(key, nonce, aad, pt) { const c = createCipheriv("aes-256-gcm", key, nonce); c.setAAD(aad); return cat([c.update(pt), c.final(), c.getAuthTag()]); }
function gcmDec(key, nonce, aad, ct, tag) { const d = createDecipheriv("aes-256-gcm", key, nonce); d.setAAD(aad); d.setAuthTag(tag); return cat([d.update(ct), d.final()]); }

// ---------- constantes et clés de test (spec §2) ----------
const LEN = 200, SIGNED_END = 136;
const T0 = 1796000000;
const s = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
const room_id = hkdf(s, utf8("wingpulse v1 room"), 16);
const joinSigData = (pub, t) => cat([utf8("wingpulse v1 joinsig"), room_id, pub, u32(t)]);
const relay_auth = hkdf(s, utf8("wingpulse v1 relay"), 32);
const kSender = (kgrp, pub) => hkdf(kgrp, cat([utf8("wingpulse v1 sender"), pub]), 32);
const kWrap = (shared, target, e) => hkdf(shared, cat([utf8("wingpulse v1 wrap"), target, u16(e)]), 32);
const kHello = (shared, sender) => hkdf(shared, cat([utf8("wingpulse v1 hello"), sender]), 32);
const memberId = (pub) => sha256(pub).subarray(0, 8);

const P = {};
for (const [n, i] of [["Vortex", 1], ["Talia", 2], ["Iskra", 3], ["Orin", 4], ["Intrus", 5], ["Iskra2", 6]])
	P[n] = { ed: pair(fill(32, i), "ed"), x: pair(fill(32, 0x10 + i), "x") };
const CHEF = P.Vortex;
const NAME = new Map(Object.entries(P).map(([n, k]) => [hex(k.ed.pub), n]));
const nameOf = (pub) => NAME.get(hex(pub)) ?? hex(pub).slice(0, 8);
const K = { 1: fill(32, 0xa1), 2: fill(32, 0xa2) }; // tirées au hasard en vrai
const id = (n) => memberId(P[n].ed.pub);
const nonceOf = (vid) => sha256(utf8("nonce " + vid)).subarray(0, 12); // fixe ici, aléatoire en vrai

// ---------- construction des messages (spec §4) ----------
const header = (kind, epoch, pub, seq, t, version = 1) => cat([Buffer.from([version, kind]), u16(epoch), pub, u32(seq), u32(t)]);
function finish(who, head, body, o = {}) {
	let b = cat([head, body]);
	if (b.length !== SIGNED_END) throw new Error("corps de taille " + b.length);
	if (o.afterBody) b = o.afterBody(b);
	let m = cat([b, sign(null, b, P[who].ed.priv)]);
	if (o.afterSign) m = o.afterSign(m);
	return m;
}
const Z8 = Buffer.alloc(8);
function statePt(f) {
	const p = Buffer.alloc(64);
	p[0] = f.health; p[1] = f.res1 ?? 0; p[2] = f.loco; p[3] = f.res3 ?? 0; p[4] = f.presence; p[5] = f.role;
	p[6] = f.flags ?? 0; p[7] = f.rfTtl ?? 0;
	p.writeUInt16BE(f.medReq ?? 0, 8); p.writeUInt16BE(f.rfReq ?? 0, 10);
	(f.ackMed?.id ?? Z8).copy(p, 12); p.writeUInt16BE(f.ackMed?.req ?? 0, 20);
	(f.ackRf?.id ?? Z8).copy(p, 22); p.writeUInt16BE(f.ackRf?.req ?? 0, 30);
	const nick = Buffer.from(f.nick, "latin1");
	p[32] = f.nickLen ?? nick.length; nick.copy(p, 33, 0, Math.min(16, nick.length));
	// Brouillon 5 : escouade (octet 1) et annonce du chef (octets 49 à 63).
	if (f.squad !== undefined) p[1] = f.squad;
	if (f.ann === "org") { const g = Buffer.from(f.name, "latin1"); p[49] = 1; p[50] = f.nameLen ?? g.length; g.copy(p, 51, 0, Math.min(13, g.length)); }
	if (f.ann === "squad") { const g = Buffer.from(f.name ?? "", "latin1"); p[49] = 2; p[50] = f.index | (f.kind << 4); p[51] = f.nameLen ?? g.length; g.copy(p, 52, 0, Math.min(12, g.length)); }
	if (f.ann === "assign") { p[49] = 3; p[50] = f.to; (f.target ?? Z8).copy(p, 51); }
	if (f.annType !== undefined) p[49] = f.annType;
	if (f.patch) f.patch(p);
	return p;
}
function mState({ vid, who, seq, t, epoch, pt, key, version, kind = 1, pubOverride, afterBody, afterSign }) {
	const pub = pubOverride ?? P[who].ed.pub;
	const head = header(kind, epoch, pub, seq, t, version);
	const nonce = nonceOf(vid);
	const body = cat([nonce, gcmEnc(key ?? kSender(K[epoch] ?? K[1], pub), nonce, head, pt)]);
	return finish(who, head, body, { afterBody, afterSign });
}
function mOrder({ who = "Vortex", seq, t, op, target, afterSign }) {
	return finish(who, header(2, 0, P[who].ed.pub, seq, t), cat([Buffer.from([op]), P[target].ed.pub, Buffer.alloc(59)]), { afterSign });
}
function mWrap({ vid, who = "Vortex", seq, t, epoch, target, kgrp, afterBody }) {
	const head = header(3, epoch, P[who].ed.pub, seq, t), tpub = P[target].ed.pub, nonce = nonceOf(vid);
	const key = kWrap(dh(P[who].x.priv, P[target].x.pub), tpub, epoch);
	return finish(who, head, cat([tpub, nonce, gcmEnc(key, nonce, cat([head, tpub]), kgrp ?? K[epoch])]), { afterBody });
}
function mHello({ vid, who, seq, t, nick, nickLen, role, patch, chefX }) {
	const pub = P[who].ed.pub, head = header(4, 0, pub, seq, t), xpub = P[who].x.pub, nonce = nonceOf(vid);
	const pt = Buffer.alloc(32), nb = Buffer.from(nick, "latin1");
	pt[0] = nickLen ?? nb.length; nb.copy(pt, 1, 0, Math.min(16, nb.length)); pt[17] = role;
	if (patch) patch(pt);
	const key = kHello(dh(P[who].x.priv, chefX ?? CHEF.x.pub), pub);
	return finish(who, head, cat([xpub, nonce, gcmEnc(key, nonce, cat([head, xpub, nonce]), pt)]));
}

// ---------- validations (spec §6) ----------
const ok = (v, max, extra = []) => v <= max || extra.includes(v);
const NICK = /^[A-Za-z0-9_-]+$/;
function checkNick(len, bytes) {
	if (len < 1 || len > 16) return "nick_len hors bornes";
	if (!NICK.test(bytes.subarray(0, len).toString("latin1"))) return "pseudo hors alphabet";
	if (!isZero(bytes.subarray(len, 16))) return "octets après le pseudo non nuls";
	return null;
}
function validateState(p, fromChef) {
	if (!ok(p[0], 5, [0xff])) return "health hors énumération";
	if (p[1] > 6) return "squad hors bornes";
	if (!ok(p[2], 3, [0xff])) return "locomotion hors énumération";
	if (p[3] !== 0) return "octet réservé 3 non nul (ancienne coque)";
	if (p[4] > 1) return "presence hors énumération";
	if (p[2] === 3 && !(p[0] === 0 || p[0] === 0xff)) return "au sol avec une santé non nulle";
	if (p[4] === 1 && (!(p[0] === 0 || p[0] === 0xff) || !(p[2] === 3 || p[2] === 0xff))) return "pause avec des vitaux partagés";
	if (!ok(p[5], 11, [0xff])) return "role hors énumération";
	if (p[6] & 0xe0) return "flags : bit réservé à 1";
	if (fromChef ? p[7] < 1 || p[7] > 60 : p[7] !== 0) return fromChef ? "rf_ttl du chef hors 1..60" : "rf_ttl non nul hors du chef";
	if (!!(p[6] & 1) !== (p.readUInt16BE(8) !== 0)) return "bit0 et med_req_id incohérents";
	if (!!(p[6] & 2) !== (p.readUInt16BE(10) !== 0)) return "bit1 et rf_req_id incohérents";
	for (const o of [12, 22]) if (isZero(p.subarray(o, o + 8)) !== (p.readUInt16BE(o + 8) === 0)) return "réponse incohérente (cible et numéro)";
	if (p[6] & 8 && isZero(p.subarray(12, 20))) return "bit3 (soigné) sans réponse au médecin";
	if (p[6] & 16 && isZero(p.subarray(22, 30))) return "bit4 (je suis là) sans réponse au renfort";
	const bad = checkNick(p[32], p.subarray(33, 49));
	if (bad) return bad;
	if (!fromChef) return isZero(p.subarray(49, 64)) ? null : "annonce hors des trames du chef";
	const name = (o, min) => {
		const len = p[o];
		if (len < min || len > 12) return "longueur de nom hors bornes";
		if (!/^[A-Za-z0-9_-]*$/.test(p.subarray(o + 1, o + 1 + len).toString("latin1"))) return "nom hors alphabet";
		return isZero(p.subarray(o + 1 + len, 64)) ? null : "octets après le nom non nuls";
	};
	switch (p[49]) {
		case 0: return isZero(p.subarray(50, 64)) ? null : "annonce vide non nulle";
		case 1: return name(50, 1);
		case 2: {
			const index = p[50] & 0x0f, kind = p[50] >> 4;
			if (index < 1 || index > 6) return "numéro d'escouade hors bornes";
			if (kind > 3) return "type d'escouade hors énumération";
			if (kind === 0 && p[51] !== 0) return "escouade supprimée avec un nom";
			return name(51, 0);
		}
		case 3:
			if (p[50] > 6) return "rangement : escouade hors bornes";
			if (isZero(p.subarray(51, 59))) return "rangement sans membre";
			return isZero(p.subarray(59, 64)) ? null : "octets après le rangement non nuls";
		default: return "ann_type hors énumération";
	}
}
const GROUP_KIND = ["groupe", "raid", "escadron"];
function announceOf(p) {
	const str = (o) => p.subarray(o + 1, o + 1 + p[o]).toString("latin1");
	if (p[49] === 1) return { type: "orga", name: str(50) };
	if (p[49] === 2) return { type: "escouade", index: p[50] & 0x0f, label: p[50] >> 4 ? { kind: GROUP_KIND[(p[50] >> 4) - 1], name: str(51) } : null };
	if (p[49] === 3) return { type: "rangement", squad: p[50], member_id: hex(p.subarray(51, 59)) };
	return null;
}
const LOCO = ["assis", "à pied", "EVA", "au sol"];
function decodeState(p, fromChef) {
	const ack = (o, bit) => (isZero(p.subarray(o, o + 8)) ? null : { member_id: hex(p.subarray(o, o + 8)), req: p.readUInt16BE(o + 8), done: !!(p[6] & bit) });
	return {
		health: p[0] === 0xff ? "non partagé" : p[0] === 0 ? (p[2] === 3 ? "0/5 au sol" : "0/5 mort") : `${p[0]}/5`,
		locomotion: p[2] === 0xff ? "non partagé" : LOCO[p[2]],
		presence: p[4] ? "pause" : "actif", role: p[5] === 0xff ? "non déclaré" : p[5],
		medic_request: p[6] & 1 ? p.readUInt16BE(8) : null, backup_request: p[6] & 2 ? p.readUInt16BE(10) : null,
		overlay_ok: !!(p[6] & 4), ack_medic: ack(12, 8), ack_backup: ack(22, 16),
		nick: p.subarray(33, 33 + p[32]).toString("latin1"), squad: p[1],
		...(fromChef ? { backup_ttl_min: p[7], announce: announceOf(p) } : {}),
	};
}

// étapes 1 à 5, communes (spec §6)
function common(m, now, last) {
	if (m.length !== LEN) return { r: { result: "ignore", step: 1, reason: "taille" } };
	if (m[0] !== 1 || ![1, 2, 3, 4].includes(m[1])) return { r: { result: "ignore", step: 2, reason: "version ou type inconnu" } };
	const pub = m.subarray(4, 36), t = m.readUInt32BE(40), seq = m.readUInt32BE(36);
	if (Math.abs(t - now) > 15) return { r: { result: "ignore", step: 3, reason: "horodatage hors ±15 s" } };
	if (!verify(null, m.subarray(0, SIGNED_END), edKey(pub), m.subarray(SIGNED_END))) return { r: { result: "ignore", step: 4, reason: "signature" } };
	return { pub, seq, last };
}
function seqCheck(c) {
	const k = hex(c.pub), prev = c.last.get(k);
	if (prev !== undefined && c.seq <= prev) return { result: "ignore", step: 5, reason: "rejeu (seq)" };
	c.gap = prev !== undefined && c.seq > prev + 1;
	c.last.set(k, c.seq);
	return null;
}

// ---------- client membre de référence ----------
class Member {
	constructor(me) { this.me = me; this.key = null; this.epoch = 0; this.last = new Map(); }
	receive(m, now) {
		const c = common(m, now, this.last);
		if (c.r) return c.r;
		const kind = m[1], epoch = m.readUInt16BE(2);
		if (kind === 2 || kind === 4) return { result: "ignore", step: 2, reason: "type non destiné à un membre" };
		if (kind === 3 && !c.pub.equals(CHEF.ed.pub)) return { result: "ignore", step: 4, reason: "remise de clé non signée par le chef" };
		const bad = seqCheck(c);
		if (bad) return bad;
		if (kind === 3) {
			if (!m.subarray(44, 76).equals(P[this.me].ed.pub)) return { result: "ignore", step: "K", reason: "remise destinée à un autre" };
			if (epoch <= this.epoch) return { result: "ignore", step: "K", reason: "époque déjà passée" };
			let k;
			try { k = gcmDec(kWrap(dh(P[this.me].x.priv, CHEF.x.pub), P[this.me].ed.pub, epoch), m.subarray(76, 88), m.subarray(0, 76), m.subarray(88, 120), m.subarray(120, 136)); }
			catch { return { result: "ignore", step: "K", reason: "déchiffrement (chef non conforme)" }; }
			this.key = k; this.epoch = epoch; // l'ancienne clé est oubliée tout de suite
			return { result: "clé installée", epoch };
		}
		if (epoch !== this.epoch || !this.key) return { result: "ignore", step: 6, reason: "époque différente de la courante" };
		let p;
		try { p = gcmDec(kSender(this.key, c.pub), m.subarray(44, 56), m.subarray(0, 44), m.subarray(56, 120), m.subarray(120, 136)); }
		catch { return { result: "non_conforme", step: 7, reason: "déchiffrement" }; }
		const fromChef = c.pub.equals(CHEF.ed.pub);
		const v = validateState(p, fromChef);
		if (v) return { result: "non_conforme", step: 8, reason: v };
		return { result: "accepte", gap: c.gap, fields: decodeState(p, fromChef) };
	}
}

// ---------- client chef : présentations (kind 4) ----------
class ChefInbox {
	last = new Map();
	receive(m, now) {
		const c = common(m, now, this.last);
		if (c.r) return c.r;
		if (m[1] !== 4) return { result: "ignore", step: 2, reason: "pas une présentation" };
		const bad = seqCheck(c);
		if (bad) return bad;
		let pt;
		try { pt = gcmDec(kHello(dh(CHEF.x.priv, m.subarray(44, 76)), c.pub), m.subarray(76, 88), m.subarray(0, 88), m.subarray(88, 120), m.subarray(120, 136)); }
		catch { return { result: "non_conforme", step: "H", reason: "déchiffrement" }; }
		const n = checkNick(pt[0], pt.subarray(1, 17));
		if (n) return { result: "non_conforme", step: "H", reason: n };
		if (!ok(pt[17], 11, [0xff])) return { result: "non_conforme", step: "H", reason: "role hors énumération" };
		if (!isZero(pt.subarray(18, 32))) return { result: "non_conforme", step: "H", reason: "bourrage non nul" };
		return { result: "accepte", fields: { nick: pt.subarray(1, 1 + pt[0]).toString("latin1"), role: pt[17] === 0xff ? "non déclaré" : pt[17], fingerprint: hex(memberId(c.pub)).slice(0, 4).toUpperCase() } };
	}
}

// ---------- relais de référence (spec §3 et §8) ----------
class Relay {
	constructor({ expires, maxMembers }) {
		this.expires = expires; this.max = maxMembers;
		this.sockets = new Map(); this.banned = new Set(); this.everAdmitted = new Set(); this.chefSeq = 0; this.cadence = new Map();
	}
	proof(pub, t) { return createHmac("sha256", relay_auth).update(cat([utf8("wingpulse v1 join"), room_id, pub, u32(t)])).digest(); }
	join(pub, t, proof, sig, now) {
		const k = hex(pub);
		if (!timingSafeEqual(proof, this.proof(pub, t))) return { action: "refuser", reason: "preuve invalide" };
		if (!verify(null, joinSigData(pub, t), edKey(pub), sig)) return { action: "refuser", reason: "signature de jonction invalide" };
		if (Math.abs(t - now) > 60) return { action: "refuser", reason: "horodatage hors ±60 s" };
		if (this.banned.has(k)) return { action: "refuser", reason: "clé bannie" };
		if (!this.everAdmitted.has(k) && now > this.expires) return { action: "refuser", reason: "invitation expirée" };
		const isChef = pub.equals(CHEF.ed.pub);
		if (!isChef && [...this.sockets.values()].filter((x) => x.state === "attente").length >= 8) return { action: "refuser", reason: "salle d'attente pleine" };
		const state = isChef || this.everAdmitted.has(k) ? "admis" : "attente";
		if (state === "admis") this.everAdmitted.add(k);
		this.sockets.set(k, { pub, state, lastHello: null }); // cadence par clé (this.cadence), pas par socket
		return { action: "accepter", state };
	}
	admittedExcept(k) { return [...this.sockets.entries()].filter(([x, s]) => x !== k && s.state === "admis").map(([, s]) => nameOf(s.pub)); }
	close(k, code, reason) { this.sockets.delete(k); return { action: "fermer", code, reason }; }
	receive(fromPub, m, ms) {
		const k = hex(fromPub), so = this.sockets.get(k), now = T0 + Math.floor(ms / 1000);
		if (!so) return { action: "jeter", reason: "socket inconnu" };
		if (m.length !== LEN) return this.close(k, 1009, "taille");
		if (m[0] !== 1 || ![1, 2, 3, 4].includes(m[1])) return this.close(k, 1008, "version ou type inconnu");
		if (!m.subarray(4, 36).equals(so.pub)) return this.close(k, 1008, "sender_pub ≠ jonction");
		const isChef = so.pub.equals(CHEF.ed.pub);
		switch (m[1]) {
			case 1: {
				if (so.state !== "admis") return this.close(k, 1008, "état envoyé depuis la salle d'attente");
				const c = this.cadence.get(k) ?? { last: null, strikes: 0 };
				if (c.last !== null && ms - c.last < 2500) {
					c.strikes++; this.cadence.set(k, c);
					if (c.strikes > 3) { this.cadence.delete(k); return this.close(k, 1008, `cadence, faute ${c.strikes} : bannie 10 min`); }
					return { action: "jeter", reason: `cadence, faute ${c.strikes}` };
				}
				c.last = ms; this.cadence.set(k, c);
				return { action: "diffuser", to: this.admittedExcept(k) };
			}
			case 2: {
				if (!isChef) return this.close(k, 1008, "ordre d'un non-chef");
				if (!verify(null, m.subarray(0, SIGNED_END), edKey(so.pub), m.subarray(SIGNED_END))) return { action: "jeter", reason: "ordre : signature" };
				const seq = m.readUInt32BE(36), t = m.readUInt32BE(40);
				if (seq <= this.chefSeq) return { action: "jeter", reason: "ordre : rejeu (seq)" };
				if (Math.abs(t - now) > 15) return { action: "jeter", reason: "ordre : horodatage" };
				const op = m[44], target = m.subarray(45, 77), tk = hex(target);
				if (![1, 2].includes(op) || !isZero(m.subarray(77, SIGNED_END))) return { action: "jeter", reason: "ordre non conforme" };
				this.chefSeq = seq;
				if (op === 1) {
					const t2 = this.sockets.get(tk);
					if (!t2 || t2.state !== "attente") return { action: "jeter", reason: "admission : pas en attente" };
					if (this.everAdmitted.size - 1 >= this.max) return { action: "jeter", reason: "admission : groupe plein" };
					t2.state = "admis"; this.everAdmitted.add(tk);
					return { action: "exécuter", effect: `admission de ${nameOf(target)}` };
				}
				this.banned.add(tk); this.everAdmitted.delete(tk); this.cadence.delete(tk);
				const was = this.sockets.delete(tk);
				return { action: "exécuter", effect: `${nameOf(target)} : ${was ? "socket coupé, " : ""}clé bannie` };
			}
			case 3: {
				if (!isChef) return this.close(k, 1008, "remise de clé d'un non-chef");
				const tk = hex(m.subarray(44, 76)), t3 = this.sockets.get(tk);
				if (!t3 || t3.state !== "admis") return { action: "jeter", reason: "destinataire absent ou non admis" };
				return { action: "transmettre", to: [nameOf(t3.pub)] };
			}
			case 4: {
				if (so.state !== "attente") return { action: "jeter", reason: "présentation d'un membre déjà admis" };
				if (so.lastHello !== null && ms - so.lastHello < 10000) return { action: "jeter", reason: "présentation trop rapprochée" };
				so.lastHello = ms;
				return { action: "transmettre", to: ["Vortex"] };
			}
		}
	}
}

// ======================================================================
// Vecteurs
// ======================================================================
const B = {
	Vortex: { health: 5, loco: 0, presence: 0, role: 0, nick: "Vortex", rfTtl: 10 },
	Orin: { health: 4, loco: 0, presence: 0, role: 4, nick: "Orin" },
	Iskra: { health: 3, loco: 0, presence: 0, role: 5, nick: "Iskra" },
};
const PAUSE = { health: 0xff, loco: 0xff, presence: 1 };
const seqs = {}; const nx = (who) => (seqs[who] = (seqs[who] ?? 0) + 1);
let clock = T0; const tick = (d = 1) => (clock += d);

// ---- 1. Client membre : Talia reçoit (dans l'ordre, état gardé) ----
const MV = [];
const addM = (vid, desc, bytes, expect, now) => MV.push({ id: vid, desc, bytes, now, expect });
const st = (vid, who, epoch, f, o = {}) => { const t = o.t ?? tick(); return [mState({ vid, who, seq: o.seq ?? nx(who), t, epoch, pt: statePt(f), ...o }), o.now ?? t]; };
const ACC = { result: "accepte" }, KEY = (e) => ({ result: "clé installée", epoch: e });
const ign = (step) => ({ result: "ignore", step }), nc = (step) => ({ result: "non_conforme", step });
const M = (vid, desc, [b, now], exp) => addM(vid, desc, b, exp, now);
const wrap = (vid, o) => { const t = o.t ?? tick(); return [mWrap({ vid, seq: o.seq ?? nx(o.who ?? "Vortex"), t, ...o }), t]; };

M("K01", "Chef → Talia : première clé de groupe (époque 1)", wrap("K01", { epoch: 1, target: "Talia" }), KEY(1));
M("V01", "Chef : état normal", st("V01", "Vortex", 1, B.Vortex), ACC);
M("V02", "Orin : 2/5, renfort n° 1, accepte l'overlay", st("V02", "Orin", 1, { ...B.Orin, health: 2, flags: 0b110, rfReq: 1 }), ACC);
M("V03", "Iskra : « J'arrive » sur le renfort n° 1 d'Orin", st("V03", "Iskra", 1, { ...B.Iskra, ackRf: { id: id("Orin"), req: 1 } }), ACC);
M("V04", "Orin : 1/5, à pied, médecin n° 1 + renfort", st("V04", "Orin", 1, { ...B.Orin, health: 1, loco: 1, flags: 0b111, medReq: 1, rfReq: 1 }), ACC);
M("V05", "Iskra : « J'y vais » sur le médecin n° 1 d'Orin", st("V05", "Iskra", 1, { ...B.Iskra, ackMed: { id: id("Orin"), req: 1 } }), ACC);
M("V06", "Orin : pause (vitaux non partagés)", st("V06", "Orin", 1, { ...B.Orin, ...PAUSE }), ACC);
M("V07", "Orin : mort pendant la pause, médecin n° 2", st("V07", "Orin", 1, { ...B.Orin, ...PAUSE, health: 0, flags: 1, medReq: 2 }), ACC);
M("V09", "Orin : au sol (ACTOR_DOWNED), santé 0, médecin n° 3", st("V09", "Orin", 1, { ...B.Orin, health: 0, loco: 3, flags: 1, medReq: 3 }), ACC);
M("V11", "Orin : au sol pendant la pause (reste visible)", st("V11", "Orin", 1, { ...B.Orin, ...PAUSE, health: 0, loco: 3, flags: 1, medReq: 3 }), ACC);
M("V10", "Chef : durée de vie du renfort réglée à 30 min", st("V10", "Vortex", 1, { ...B.Vortex, rfTtl: 30 }), ACC);
M("V12", "Iskra : « Soigné » sur le médecin n° 3 d'Orin (clôture, brouillon 4)", st("V12", "Iskra", 1, { ...B.Iskra, flags: 0b1000, ackMed: { id: id("Orin"), req: 3 } }), ACC);
M("V13", "Iskra : « Je suis là » sur le renfort n° 1 d'Orin", st("V13", "Iskra", 1, { ...B.Iskra, flags: 0b10000, ackRf: { id: id("Orin"), req: 1 } }), ACC);
M("V14", "Chef : nom de l'orga « Slipper-Star » (brouillon 5)", st("V14", "Vortex", 1, { ...B.Vortex, ann: "org", name: "Slipper-Star" }), ACC);
M("V15", "Chef : escouade 2 = « Raid Phoenix-2 »", st("V15", "Vortex", 1, { ...B.Vortex, ann: "squad", index: 2, kind: 2, name: "Phoenix-2" }), ACC);
M("V16", "Chef : escouade 3 = escadron sans nom", st("V16", "Vortex", 1, { ...B.Vortex, ann: "squad", index: 3, kind: 3 }), ACC);
M("V17", "Chef : escouade 3 supprimée", st("V17", "Vortex", 1, { ...B.Vortex, ann: "squad", index: 3, kind: 0 }), ACC);
M("V18", "Chef : range Orin dans l'escouade 2", st("V18", "Vortex", 1, { ...B.Vortex, ann: "assign", to: 2, target: id("Orin") }), ACC);
M("V19", "Orin : dans l'escouade 2 (octet 1)", st("V19", "Orin", 1, { ...B.Orin, squad: 2 }), ACC);
seqs.Orin += 4; // V08 : 4 trames perdues après V11
M("V08", "Orin : 4 trames perdues → acceptée, « liaison instable » ; santé non partagée", st("V08", "Orin", 1, { ...B.Orin, health: 0xff, role: 0xff }), { result: "accepte", gap: true });

const O = (vid, f = {}, o = {}) => st(vid, "Orin", 1, { ...B.Orin, ...f }, o);
const OP = (vid, patch) => st(vid, "Orin", 1, { ...B.Orin, patch });
M("I01", "Taille 199", O("I01", {}, { afterSign: (b) => b.subarray(0, 199) }), ign(1));
M("I02", "Taille 204 : « altitude » (u32) ajoutée en fin", O("I02", {}, { afterSign: (b) => cat([b, u32(1250)]) }), ign(1));
M("I03", "Version 2 (signée)", O("I03", {}, { version: 2 }), ign(2));
M("I04", "Type 5 (inconnu, signé)", O("I04", {}, { kind: 5 }), ign(2));
{ const t = tick(); M("I05", "Horodatage 16 s dans le futur", O("I05", {}, { t, now: t - 16 }), ign(3)); }
{ const t = tick(); M("I06", "Horodatage 16 s dans le passé", O("I06", {}, { t, now: t + 16 }), ign(3)); }
M("I07", "Signature modifiée (1 bit)", O("I07", {}, { afterSign: (b) => { const c = Buffer.from(b); c[150] ^= 1; return c; } }), ign(4));
M("I08", "sender_pub d'Iskra, signée par Orin (usurpation)", O("I08", {}, { pubOverride: P.Iskra.ed.pub }), ign(4));
{ const v = MV.find((x) => x.id === "V06"); addM("I09", "Rejeu exact de V06", v.bytes, ign(5), v.now); }
M("I10", "seq 3 (inférieur au dernier vu), signée", O("I10", {}, { seq: 3 }), ign(5));
M("I11", "Époque 3 (inconnue)", st("I11", "Orin", 3, B.Orin), ign(6));
M("I12", "Tag GCM modifié puis re-signé", O("I12", {}, { afterBody: (b) => { const c = Buffer.from(b); c[135] ^= 1; return c; } }), nc(7));
M("I13", "Chiffrée avec k_grp au lieu de k_s", O("I13", {}, { key: K[1] }), nc(7));
M("I14", "health = 6", O("I14", { health: 6 }), nc(8));
M("I15", "health = 0xFE", O("I15", { health: 0xfe }), nc(8));
M("I16", "locomotion = 4", O("I16", { loco: 4 }), nc(8));
M("I17", "Octet 3 non nul (« coque » réintroduite)", O("I17", { res3: 1 }), nc(8));
M("I18", "role = 12", O("I18", { role: 12 }), nc(8));
M("I19", "presence = 2", O("I19", { presence: 2 }), nc(8));
M("I20", "Pause avec la santé partagée (3/5)", O("I20", { ...PAUSE, health: 3 }), nc(8));
M("I21", "flags bit 5 (« misl » dans un bit libre)", O("I21", { flags: 0b100000 }), nc(8));
M("I38", "bit3 (« Soigné ») sans réponse au médecin", O("I38", { flags: 0b1000 }), nc(8));
M("I39", "bit4 (« Je suis là ») sans réponse au renfort", O("I39", { flags: 0b10000 }), nc(8));
M("I40", "Annonce (nom d'orga) dans la trame d'un membre", O("I40", { ann: "org", name: "Phoenix" }), nc(8));
M("I41", "Chef : ann_type = 4", st("I41", "Vortex", 1, { ...B.Vortex, annType: 4 }), nc(8));
M("I42", "Chef : nom d'orga « <b>x</b> »", st("I42", "Vortex", 1, { ...B.Vortex, ann: "org", name: "<b>x</b>" }), nc(8));
M("I43", "Chef : nom d'orga de 13 caractères", st("I43", "Vortex", 1, { ...B.Vortex, ann: "org", name: "ABCDEFGHIJKLM" }), nc(8));
M("I44", "Chef : nom d'orga vide", st("I44", "Vortex", 1, { ...B.Vortex, ann: "org", name: "" }), nc(8));
M("I45", "Chef : octet 63 non nul après le nom d'orga", st("I45", "Vortex", 1, { ...B.Vortex, ann: "org", name: "A", patch: (p) => { p[63] = 1; } }), nc(8));
M("I46", "Chef : escouade n° 7", st("I46", "Vortex", 1, { ...B.Vortex, ann: "squad", index: 7, kind: 1 }), nc(8));
M("I47", "Chef : escouade de type 4", st("I47", "Vortex", 1, { ...B.Vortex, ann: "squad", index: 1, kind: 4 }), nc(8));
M("I48", "Chef : escouade supprimée avec un nom", st("I48", "Vortex", 1, { ...B.Vortex, ann: "squad", index: 1, kind: 0, name: "Fantome" }), nc(8));
M("I49", "Chef : rangement dans l'escouade 7", st("I49", "Vortex", 1, { ...B.Vortex, ann: "assign", to: 7, target: id("Orin") }), nc(8));
M("I50", "Chef : rangement sans membre", st("I50", "Vortex", 1, { ...B.Vortex, ann: "assign", to: 1 }), nc(8));
M("I51", "Orin : escouade 7 (octet 1)", O("I51", { squad: 7 }), nc(8));
M("I22", "rf_ttl = 10 envoyé par un membre (réservé au chef)", O("I22", { rfTtl: 10 }), nc(8));
M("I36", "Au sol avec la santé à 1/5 (au sol = santé 0)", O("I36", { health: 1, loco: 3 }), nc(8));
M("I37", "Pause avec la posture « à pied »", O("I37", { ...PAUSE, loco: 1 }), nc(8));
M("I33", "Octet 1 = 0x20 (« température » à la place de l'escouade)", O("I33", { res1: 0x20 }), nc(8));
M("I34", "Chef : rf_ttl = 0", st("I34", "Vortex", 1, { ...B.Vortex, rfTtl: 0 }), nc(8));
M("I35", "Chef : rf_ttl = 61", st("I35", "Vortex", 1, { ...B.Vortex, rfTtl: 61 }), nc(8));
M("I23", "bit0 avec med_req_id = 0", O("I23", { flags: 1 }), nc(8));
M("I24", "med_req_id = 5 sans bit0", O("I24", { medReq: 5 }), nc(8));
M("I25", "ack_med : cible sans numéro", O("I25", { ackMed: { id: id("Iskra"), req: 0 } }), nc(8));
M("I26", "Pseudo « <img> »", O("I26", { nick: "<img>" }), nc(8));
M("I27", "nick_len = 0", O("I27", { nickLen: 0 }), nc(8));
M("I28", "nick_len = 17", O("I28", { nick: "ABCDEFGHIJKLMNOPQ" }), nc(8));
M("I29", "Octets après le pseudo (« uec_balance » caché)", OP("I29", (p) => p.writeUInt32BE(15001986, 40)), nc(8));
M("I30", "Bourrage : octet 63 = 0x01 (« altitude »)", OP("I30", (p) => { p[63] = 1; }), nc(8));
{ const t = tick(); M("I31", "Ordre au relais (type 2) reçu par un membre", [mOrder({ seq: nx("Vortex"), t, op: 1, target: "Orin" }), t], ign(2)); }
{ const t = tick(); M("I32", "Présentation (type 4) reçue par un membre", [mHello({ vid: "I32", who: "Intrus", seq: nx("Intrus"), t, nick: "Kael", role: 5 }), t], ign(2)); }
M("K02", "Remise de clé destinée à Iskra", wrap("K02", { epoch: 2, target: "Iskra" }), ign("K"));
M("K03", "Remise de clé signée par Orin (non-chef)", wrap("K03", { who: "Orin", epoch: 2, target: "Talia" }), ign(4));
M("K04", "Remise de clé pour l'époque 1 (déjà passée)", wrap("K04", { epoch: 1, target: "Talia" }), ign("K"));
M("K05", "Remise de clé au tag modifié, re-signée", wrap("K05", { epoch: 2, target: "Talia", afterBody: (b) => { const c = Buffer.from(b); c[135] ^= 1; return c; } }), ign("K"));
// --- exclusion d'Iskra : le chef passe à l'époque 2 et ne la remet qu'aux restants ---
M("K06", "Chef → Talia : nouvelle clé (époque 2), après l'exclusion d'Iskra", wrap("K06", { epoch: 2, target: "Talia" }), KEY(2));
M("X01", "Chef : état, époque 2", st("X01", "Vortex", 2, B.Vortex), ACC);
M("X02", "Iskra (exclue) : état avec l'ancienne clé (époque 1)", st("X02", "Iskra", 1, B.Iskra), ign(6));
M("X03", "Iskra (exclue) : annonce l'époque 2 sans en avoir la clé", st("X03", "Iskra", 2, B.Iskra, { key: kSender(K[1], P.Iskra.ed.pub) }), nc(7));
M("X04", "Orin : pas encore basculé (époque 1)", st("X04", "Orin", 1, B.Orin), ign(6));
M("X05", "Orin : basculé (époque 2)", st("X05", "Orin", 2, B.Orin), ACC);

// ---- 2. Client chef : présentations reçues ----
const HV = [];
const hello = (vid, who, o) => { const t = tick(); return { bytes: mHello({ vid, who, seq: nx(who), t, ...o }), now: t }; };
const addH = (vid, desc, h, expect) => HV.push({ id: vid, desc, ...h, expect });
addH("H01", "Talia : présentation valide", hello("H01", "Talia", { nick: "Talia", role: 1 }), ACC);
addH("H02", "Inconnu avec le lien : présentation valide (le chef décide)", hello("H02", "Intrus", { nick: "Kael", role: 6 }), ACC);
addH("H03", "Pseudo « <img> »", hello("H03", "Intrus", { nick: "<img>", role: 6 }), nc("H"));
addH("H04", "role = 12", hello("H04", "Intrus", { nick: "Kael", role: 12 }), nc("H"));
addH("H05", "nick_len = 0", hello("H05", "Intrus", { nick: "Kael", nickLen: 0, role: 6 }), nc("H"));
addH("H06", "Bourrage non nul", hello("H06", "Intrus", { nick: "Kael", role: 6, patch: (p) => { p[31] = 1; } }), nc("H"));
addH("H07", "Chiffrée pour une autre clé que celle du chef", hello("H07", "Intrus", { nick: "Kael", role: 6, chefX: P.Orin.x.pub }), nc("H"));

// ---- 3. Relais (scénario complet, état gardé, temps en ms) ----
const EXPIRES = T0 + 7200;
const relay = new Relay({ expires: EXPIRES, maxMembers: 4 });
const RV = [];
let rms = 0;
const rsec = () => T0 + Math.floor(rms / 1000);
const rseq = {}; const rn = (w) => (rseq[w] = (rseq[w] ?? 1000) + 1);
function rJoin(rid, desc, who, expect, o = {}) {
	const now = o.now ?? rsec(), t = o.t ?? now, pub = o.pub ?? P[who].ed.pub, proof = o.proof ?? relay.proof(pub, t);
	const sig = o.sig ?? sign(null, joinSigData(pub, t), P[who].ed.priv);
	RV.push({ id: rid, desc, at_ms: rms, now, kind: "jonction", from: who, ...(o.pub ? { pub: hex(pub) } : {}), t, proof: hex(proof), sig: hex(sig), expect, got: relay.join(pub, t, proof, sig, now) });
}
function rMsg(rid, desc, who, bytes, expect) {
	RV.push({ id: rid, desc, at_ms: rms, kind: `message type ${bytes[1]}`, from: who, len: bytes.length, hex: hex(bytes), expect, got: relay.receive(P[who].ed.pub, bytes, rms) });
}
const rState = (who, epoch = 1, f = B.Orin) => mState({ vid: "r" + rms + who, who, seq: rn(who), t: rsec(), epoch, pt: statePt({ ...f, nick: who.replace("2", "") }) });
const rOrder = (op, target, who = "Vortex") => mOrder({ who, seq: rn(who), t: rsec(), op, target });
const rWrap = (target, epoch) => mWrap({ vid: "rw" + rms + target, seq: rn("Vortex"), t: rsec(), epoch, target });
const rHello = (who, nick, role) => mHello({ vid: "rh" + rms + who, who, seq: rn(who), t: rsec(), nick, role });

rJoin("R01", "Le chef crée le salon et se joint", "Vortex", "accepter");
rms = 1000; rJoin("R02", "Talia se joint avec le lien", "Talia", "accepter");
rms = 1500; rMsg("R03", "Talia se présente", "Talia", rHello("Talia", "Talia", 1), "transmettre");
rms = 4000; rMsg("R04", "Talia se présente encore (< 10 s)", "Talia", rHello("Talia", "Talia", 1), "jeter");
rms = 5000; rMsg("R05", "Le chef admet Talia", "Vortex", rOrder(1, "Talia"), "exécuter");
rms = 5100; rMsg("R06", "Le chef remet la clé (époque 1) à Talia", "Vortex", rWrap("Talia", 1), "transmettre");
rms = 6000; rMsg("R07", "Talia émet son état", "Talia", rState("Talia"), "diffuser");
rms = 7000; rJoin("R08", "Iskra se joint", "Iskra", "accepter");
rms = 7100; rMsg("R09", "Le chef admet Iskra", "Vortex", rOrder(1, "Iskra"), "exécuter");
rms = 7200; rMsg("R10", "Le chef remet la clé à Iskra", "Vortex", rWrap("Iskra", 1), "transmettre");
rms = 8000; rMsg("R11", "Iskra émet son état", "Iskra", rState("Iskra"), "diffuser");
rms = 8000; rMsg("R12", "Talia, 2 s après sa dernière trame diffusée → faute 1", "Talia", rState("Talia"), "jeter");
rms = 8500; rMsg("R13", "Talia, 2,5 s après sa dernière trame diffusée", "Talia", rState("Talia"), "diffuser");
rms = 9000; rJoin("R14", "Un inconnu qui a le lien se joint", "Intrus", "accepter");
rms = 9100; rMsg("R15", "L'inconnu émet un état depuis la salle d'attente", "Intrus", rState("Intrus"), "fermer");
rms = 9200; rJoin("R16", "Orin se joint", "Orin", "accepter");
rms = 9300; rMsg("R17", "Orin envoie un ordre « admettre Orin », signé par lui", "Orin", rOrder(1, "Orin", "Orin"), "fermer");
rms = 10000; rMsg("R18", "Le chef exclut Iskra", "Vortex", rOrder(2, "Iskra"), "exécuter");
{ const replay = RV.find((x) => x.id === "R18"); rms = 10100; RV.push({ id: "R19", desc: "Rejeu de l'ordre R18", at_ms: rms, kind: "message type 2", from: "Vortex", len: 200, hex: replay.hex, expect: "jeter", got: relay.receive(CHEF.ed.pub, Buffer.from(replay.hex, "hex"), rms) }); }
rms = 10200; rMsg("R20", "Le chef remet la clé (époque 2) à Iskra exclue", "Vortex", rWrap("Iskra", 2), "jeter");
rms = 10300; rMsg("R21", "Le chef remet la clé (époque 2) à Talia", "Vortex", rWrap("Talia", 2), "transmettre");
rms = 11000; rJoin("R22", "Iskra revient avec la même clé", "Iskra", "refuser");
rms = 11100; rJoin("R23", "Iskra revient avec de nouvelles clés", "Iskra2", "accepter");
rms = 11200; rMsg("R24", "Talia émet (époque 2) : Iskra ne reçoit rien", "Talia", rState("Talia", 2), "diffuser");
rms = 11300; rJoin("R25", "Jonction avec une preuve fausse", "Orin", "refuser", { proof: fill(32, 0) });
// Intrus : il connaît le lien (preuve valide) et joint avec la clé du chef, mais sa signature est la sienne.
rms = 11350; rJoin("R29", "Intrus avec la clé du chef, signée avec sa propre clé", "Orin", "refuser", { pub: CHEF.ed.pub, sig: sign(null, joinSigData(CHEF.ed.pub, rsec()), P.Orin.ed.priv) });
rms = 11400; rJoin("R26", "Jonction avec t décalé de 61 s", "Orin", "refuser", { t: rsec() - 61 });
rms = 11500; rJoin("R27", "Nouvelle clé après l'expiration du lien", "Orin", "refuser", { now: EXPIRES + 1, t: EXPIRES + 1 });
rms = 12000; rMsg("R28", "Talia envoie 199 octets", "Talia", rState("Talia", 2).subarray(0, 199), "fermer");

// ---------- vérification ----------
let failures = 0;
const same = (exp, got) => Object.entries(exp).every(([k, v]) => got[k] === v);
const talia = new Member("Talia");
for (const v of MV) {
	v.got = talia.receive(v.bytes, v.now);
	const exp = v.expect.result === "accepte" && v.expect.gap === undefined ? { ...v.expect, gap: false } : v.expect;
	if (!same(exp, v.got)) { failures++; console.error(`ÉCHEC ${v.id} : attendu ${JSON.stringify(exp)}, obtenu ${JSON.stringify(v.got)}`); }
}
const inbox = new ChefInbox();
for (const h of HV) { h.got = inbox.receive(h.bytes, h.now); if (!same(h.expect, h.got)) { failures++; console.error(`ÉCHEC ${h.id} : attendu ${JSON.stringify(h.expect)}, obtenu ${JSON.stringify(h.got)}`); } }
for (const r of RV) if (r.got.action !== r.expect) { failures++; console.error(`ÉCHEC ${r.id} : attendu ${r.expect}, obtenu ${JSON.stringify(r.got)}`); }
// contrôle clé : après l'exclusion, Iskra ne figure dans aucune diffusion ni transmission
for (const r of RV.filter((x) => RV.indexOf(x) > RV.findIndex((y) => y.id === "R18")))
	if ((r.got.to ?? []).some((n) => n.startsWith("Iskra"))) { failures++; console.error(`ÉCHEC ${r.id} : Iskra reçoit encore des données après son exclusion`); }
if (failures) { console.error(`${failures} vecteur(s) en échec : rien n'est écrit.`); process.exit(1); }

// ---------- écriture ----------
const link = `wingpulse://relay.example/#${base32(cat([s, CHEF.ed.pub, CHEF.x.pub, u32(EXPIRES)]))}`;
const members = Object.fromEntries(Object.entries(P).map(([n, k]) => [n, {
	ed_seed: hex(k.ed.seed), ed_pub: hex(k.ed.pub), x_seed: hex(k.x.seed), x_pub: hex(k.x.pub),
	member_id: hex(memberId(k.ed.pub)), fingerprint: hex(memberId(k.ed.pub)).slice(0, 4).toUpperCase(),
}]));
const json = {
	protocol: "wingpulse v1 (brouillon 5)", generated_by: "tools/vecteurs/generer.mjs",
	inputs: { s: hex(s), t0: T0, chef: "Vortex", k_grp: { 1: hex(K[1]), 2: hex(K[2]) }, expires: EXPIRES },
	derived: { room_id: hex(room_id), relay_auth: hex(relay_auth), link, members },
	member_talia: MV.map((v) => ({ id: v.id, desc: v.desc, receiver_now: v.now, len: v.bytes.length, hex: hex(v.bytes), expect: v.got })),
	chef_hellos: HV.map((h) => ({ id: h.id, desc: h.desc, receiver_now: h.now, len: h.bytes.length, hex: hex(h.bytes), expect: h.got })),
	relay: RV.map(({ expect, ...r }) => r),
};
writeFileSync(join(OUT, "vecteurs-v1.json"), JSON.stringify(json, null, "\t") + "\n");

const esc = (x) => String(x).replace(/\|/g, "\\|");
const res = (g) => {
	if (g.result === "accepte") return g.gap ? "accepte · liaison instable" : "accepte";
	if (g.result === "clé installée") return `clé installée (époque ${g.epoch})`;
	return `${g.result === "ignore" ? "ignoré" : "non conforme"} · étape ${g.step} (${g.reason})`;
};
const relayRes = (g) => [g.action, g.code, g.state, g.effect, g.reason, g.to && "→ " + (g.to.join(", ") || "personne")].filter(Boolean).join(" · ");
const table = (rows) => `| Id | Cas | Résultat attendu |\n|---|---|---|\n${rows.join("\n")}`;
const md = `# Vecteurs de test — protocole v1 (brouillon 5)

*Généré par \`tools/vecteurs/generer.mjs\` : ne pas modifier à la main. Les octets sont dans \`vecteurs-v1.json\`.
Chaque vecteur est vérifié par un client membre, un client chef et un relais de référence écrits d'après la spec. Si
un seul résultat diffère, le script échoue et n'écrit rien. Il vérifie aussi qu'après l'exclusion d'Iskra, plus
aucune donnée ne lui est transmise.*

Clés de test **publiques et sans valeur** : graines Ed25519 \`01…\` (Vortex, chef), \`02…\` (Talia), \`03…\` (Iskra), \`04…\`
(Orin), \`05…\` (inconnu), \`06…\` (Iskra avec de nouvelles clés) ; graines X25519 \`11…\` à \`16…\` ; secret \`000102…0f\` ;
\`k_grp\` \`a1…\` (époque 1) et \`a2…\` (époque 2) ; \`t0 = ${T0}\`. Nonces fixes pour la reproductibilité.

## Dérivations

| Valeur | Hexa |
|---|---|
| \`room_id\` | \`${hex(room_id)}\` |
| \`relay_auth\` | \`${hex(relay_auth)}\` |
${Object.entries(members).map(([n, m]) => `| ${n} : ed_pub · member_id | \`${m.ed_pub}\` · \`${m.member_id}\` (${m.fingerprint}) |`).join("\n")}

Lien (expire à \`${EXPIRES}\`, ${link.length - "wingpulse://relay.example/#".length} caractères après \`#\`) :
\`${link}\`

## 1. Client membre (Talia reçoit, dans l'ordre)

${table(MV.map((v) => `| ${v.id} | ${esc(v.desc)} | ${esc(res(v.got))} |`))}

## 2. Client chef : présentations reçues

${table(HV.map((h) => `| ${h.id} | ${esc(h.desc)} | ${esc(res(h.got))}${h.got.fields ? " : " + esc(`${h.got.fields.nick}, rôle ${h.got.fields.role}, ${h.got.fields.fingerprint}`) : ""} |`))}

## 3. Relais (scénario complet : admission, salle d'attente, exclusion, retour)

| Id | t (ms) | Cas | Résultat attendu |
|---|---|---|---|
${RV.map((r) => `| ${r.id} | ${r.at_ms} | ${esc(r.desc)} | ${esc(relayRes(r.got))} |`).join("\n")}
`;
writeFileSync(join(OUT, "vecteurs-v1.md"), md);
console.log(`${MV.length} messages côté membre, ${HV.length} présentations, ${RV.length} étapes de relais vérifiés et écrits dans docs/spec/.`);
