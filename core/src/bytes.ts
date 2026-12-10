// SPDX-License-Identifier: MPL-2.0
// Outils sur les octets. Uint8Array seulement (pas de Buffer) : le même code tourne dans Node, les Workers et le
// navigateur.

export type Bytes = Uint8Array<ArrayBuffer>;

export function concat(parts: readonly Uint8Array[]): Bytes {
	let n = 0;
	for (const p of parts) n += p.length;
	const out = new Uint8Array(n);
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

export function u16(n: number): Bytes {
	const b = new Uint8Array(2);
	new DataView(b.buffer).setUint16(0, n);
	return b;
}

export function u32(n: number): Bytes {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, n);
	return b;
}

export const readU16 = (b: Uint8Array, o: number): number => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(o);
export const readU32 = (b: Uint8Array, o: number): number => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o);

/** Copie indépendante (jamais une vue sur le message reçu). */
export const slice = (b: Uint8Array, start: number, end: number): Bytes => b.slice(start, end);

export const isZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

export function equal(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
	return d === 0;
}

export const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;

export function hex(b: Uint8Array): string {
	let s = "";
	for (const x of b) s += x.toString(16).padStart(2, "0");
	return s;
}

export function fromHex(s: string): Bytes {
	if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw new Error("hexa invalide");
	const out = new Uint8Array(s.length / 2);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
	return out;
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

/** Base32 RFC 4648, minuscules, sans « = » (spec §3). */
export function base32(b: Uint8Array): string {
	let bits = 0;
	let val = 0;
	let out = "";
	for (const x of b) {
		val = ((val << 8) | x) & 0xffff;
		bits += 8;
		while (bits >= 5) {
			out += B32[(val >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += B32[(val << (5 - bits)) & 31];
	return out;
}

/** Inverse strict de `base32` : refuse toute lettre hors alphabet et tout reste non nul. */
export function fromBase32(s: string): Bytes {
	const out: number[] = [];
	let bits = 0;
	let val = 0;
	for (const ch of s) {
		const i = B32.indexOf(ch);
		if (i < 0) throw new Error("base32 invalide");
		val = ((val << 5) | i) & 0xffff;
		bits += 5;
		if (bits >= 8) {
			out.push((val >>> (bits - 8)) & 0xff);
			bits -= 8;
		}
	}
	if (bits >= 5 || (val & ((1 << bits) - 1)) !== 0) throw new Error("base32 invalide (reste)");
	return new Uint8Array(out);
}
