// SPDX-License-Identifier: MPL-2.0
// Poignée de main au relais (spec §3, « Format de la poignée de main ») : chemin `/v1/<room_id>` et jetons de
// `Sec-WebSocket-Protocol`. Commun aux relais Node et Cloudflare.

import { fromHex } from "./bytes.ts";
import { MAX_MEMBERS } from "./relay.ts";

export const SUBPROTOCOL = "wingpulse.v1";
/** `/v1/<room_id en 32 hexa>`, rien d'autre (pas de requête, pas de barre finale). */
export const ROOM_PATH = /^\/v1\/([0-9a-f]{32})$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** Jetons : `wingpulse.v1`, `pub.<hex>`, `t.<s>`, `proof.<hex>`, `sig.<hex>`, et pour le chef `create.<relay_auth>.<expires>.<max>`. */
export interface Handshake {
	readonly pub: Uint8Array;
	readonly t: number;
	readonly proof: Uint8Array;
	/** Signature Ed25519 de la jonction par la clé `pub` (`joinSigData`). */
	readonly sig: Uint8Array;
	readonly create: { readonly relayAuth: Uint8Array; readonly expires: number; readonly maxMembers: number } | null;
}

const HEX128 = /^[0-9a-f]{128}$/;

export function parseProtocols(header: string | null | undefined): Handshake | null {
	if (!header) return null;
	const tokens = header.split(",").map((x) => x.trim());
	if (tokens.length > 6 || !tokens.includes(SUBPROTOCOL)) return null;
	let pub: Uint8Array | undefined;
	let t: number | undefined;
	let proof: Uint8Array | undefined;
	let sig: Uint8Array | undefined;
	let create: Handshake["create"] = null;
	for (const tok of tokens) {
		const [k, ...v] = tok.split(".");
		if (k === "pub" && v.length === 1 && HEX64.test(v[0]!)) pub = fromHex(v[0]!);
		else if (k === "t" && v.length === 1 && /^[0-9]{1,10}$/.test(v[0]!)) t = Number(v[0]);
		else if (k === "proof" && v.length === 1 && HEX64.test(v[0]!)) proof = fromHex(v[0]!);
		else if (k === "sig" && v.length === 1 && HEX128.test(v[0]!)) sig = fromHex(v[0]!);
		else if (k === "create" && v.length === 3 && HEX64.test(v[0]!) && /^[0-9]{1,10}$/.test(v[1]!) && /^[0-9]{1,2}$/.test(v[2]!)) {
			const maxMembers = Number(v[2]);
			if (maxMembers < 1 || maxMembers > MAX_MEMBERS) return null;
			create = { relayAuth: fromHex(v[0]!), expires: Number(v[1]), maxMembers };
		} else if (tok !== SUBPROTOCOL) return null;
	}
	return pub && t !== undefined && proof && sig ? { pub, t, proof, sig, create } : null;
}
