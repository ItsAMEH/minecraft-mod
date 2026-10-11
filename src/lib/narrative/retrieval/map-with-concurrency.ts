// src/lib/narrative/retrieval/map-with-concurrency.ts
/** Stage 1 assumption: item work may complete in any order, but results preserve input order. */

/** Default maximum number of concurrent embedding requests. */
export const DEFAULT_EMBEDDING_CONCURRENCY = 8;

/**
 * Maps items with a fixed upper bound on concurrent callbacks.
 * @param items Input items.
 * @param limit Maximum number of callbacks running at once.
 * @param callback Asynchronous item operation.
 * @returns Results in the same order as `items`.
 * @throws RangeError when `limit` is not a positive safe integer.
 */
export async function mapWithConcurrency<Item, Result>(
	items: readonly Item[],
	limit: number,
	callback: (item: Item, index: number) => Promise<Result>,
): Promise<Result[]> {
	if (!Number.isSafeInteger(limit) || limit < 1) {
		throw new RangeError("limit must be a positive safe integer");
	}
	const results = new Array<Result>(items.length);
	let nextIndex = 0;
	const workerCount = Math.min(limit, items.length);
	await Promise.all(
		Array.from({ length: workerCount }, async () => {
			while (nextIndex < items.length) {
				const index = nextIndex;
				nextIndex += 1;
				results[index] = await callback(items[index], index);
			}
		}),
	);
	return results;
}
