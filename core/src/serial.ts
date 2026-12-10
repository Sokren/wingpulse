// SPDX-License-Identifier: MPL-2.0
// File d'attente : les opérations asynchrones (WebCrypto) sont faites une par une, dans l'ordre d'arrivée.
// Sans elle, deux messages traités en parallèle pourraient lire le même `seq` ou la même époque (course).
// Indispensable dans un Durable Object, où un `await` hors stockage laisse passer l'événement suivant.

export class Serial {
	#tail: Promise<unknown> = Promise.resolve();

	run<T>(task: () => Promise<T>): Promise<T> {
		const next = this.#tail.then(task, task);
		this.#tail = next.catch(() => undefined);
		return next;
	}
}
