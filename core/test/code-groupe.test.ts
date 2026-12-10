// SPDX-License-Identifier: MPL-2.0
// Code du groupe (spec §2) : recalculé indépendamment avec node:crypto, format, dépendance à la clé et à l'époque.
import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import { test } from "node:test";
import { groupCode } from "../src/keys.ts";

const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

function reference(k: Uint8Array, epoch: number): string {
	const info = Buffer.concat([Buffer.from("wingpulse v1 code"), Buffer.from([epoch >> 8, epoch & 0xff])]);
	const n = BigInt("0x" + Buffer.from(hkdfSync("sha256", k, new Uint8Array(0), info, 8)).toString("hex")) % 10n ** 16n;
	return n.toString().padStart(16, "0").replace(/(\d{4})(?=\d)/g, "$1 ");
}

test("code du groupe : 16 chiffres en 4 blocs, égal au calcul de référence", async () => {
	const c = await groupCode(key, 1);
	assert.match(c, /^\d{4} \d{4} \d{4} \d{4}$/);
	assert.equal(c, reference(key, 1));
	assert.equal(await groupCode(key, 2), reference(key, 2));
});

test("code du groupe : change avec l'époque et avec la clé, stable sinon", async () => {
	const c1 = await groupCode(key, 1);
	assert.equal(await groupCode(key, 1), c1);
	assert.notEqual(await groupCode(key, 2), c1);
	const other = key.slice();
	other[0]! ^= 1;
	assert.notEqual(await groupCode(other, 1), c1);
});
