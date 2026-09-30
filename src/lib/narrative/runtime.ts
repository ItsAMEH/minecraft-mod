// src/lib/narrative/runtime.ts
/**
 * Stage 1 assumption: narrative logic shares one small injected clock/RNG boundary before higher-level turn behavior is added.
 */

/** Supplies the current Unix timestamp in milliseconds (ms). */
export type NarrativeClock = () => number;

/** Supplies a random sample in the half-open interval [0, 1). */
export type NarrativeRng = () => number;

/** Runtime dependencies available to deterministic narrative logic. */
export interface NarrativeRuntime {
	/** @returns The injected current Unix timestamp in milliseconds (ms). */
	nowMs(): number;

	/** @returns The next injected random sample in [0, 1). */
	nextRandom(): number;
}

/** Lower bound accepted for an injected random sample. */
const MIN_RANDOM_SAMPLE = 0;
/** Exclusive upper bound accepted for an injected random sample. */
const RANDOM_SAMPLE_UPPER_BOUND = 1;

/**
 * Creates a frozen runtime adapter around caller-provided deterministic sources.
 * @param clock Source of Unix timestamps in milliseconds (ms).
 * @param rng Source of random samples in [0, 1).
 * @returns Runtime methods that validate every provider result.
 * @throws TypeError when either provider is not a function.
 * @throws RangeError when a provider returns a non-finite or out-of-range value.
 */
export function createNarrativeRuntime(
	clock: NarrativeClock,
	rng: NarrativeRng,
): NarrativeRuntime {
	if (typeof clock !== "function") {
		throw new TypeError("Narrative clock must be a function");
	}
	if (typeof rng !== "function") {
		throw new TypeError("Narrative RNG must be a function");
	}

	const runtime: NarrativeRuntime = {
		nowMs(): number {
			const timestampMs = clock();
			if (!Number.isFinite(timestampMs)) {
				throw new RangeError("Narrative clock must return a finite timestamp in milliseconds");
			}
			return timestampMs;
		},
		nextRandom(): number {
			const sample = rng();
			if (
				!Number.isFinite(sample) ||
				sample < MIN_RANDOM_SAMPLE ||
				sample >= RANDOM_SAMPLE_UPPER_BOUND
			) {
				throw new RangeError("Narrative RNG must return a finite value in [0, 1)");
			}
			return sample;
		},
	};

	return Object.freeze(runtime);
}