// SPDX-License-Identifier: MPL-2.0
// `seq` strictement croissant par émetteur, tous types confondus (spec §4). Les clés étant neuves à chaque
// lancement, on repart de 1 : un `seq` ne survit jamais à sa clé.

export class Sequencer {
	#n = 0;

	next(): number {
		if (this.#n >= 0xffffffff) throw new Error("seq épuisé : recréer les clés");
		return ++this.#n;
	}
}
