// src/__tests__/narrative/runtime.spec.ts
import { describe, expect, it } from "vitest";
import { createNarrativeRuntime } from "@/lib/narrative/runtime";

/** Verifies the injected narrative clock and random source boundary. */
describe("createNarrativeRuntime", () => {
	it("returns values from the injected clock and RNG", () => {
		const runtime = createNarrativeRuntime(() => 1_800_000_000_000, () => 0.625);

		expect(runtime.nowMs()).toBe(1_800_000_000_000);
		expect(runtime.nextRandom()).toBe(0.625);
		expect(Object.isFrozen(runtime)).toBe(true);
	});

	it("rejects a non-finite timestamp", () => {
		const runtime = createNarrativeRuntime(() => Number.NaN, () => 0.5);

		expect(() => runtime.nowMs()).toThrow(RangeError);
	});

	it.each([-0.01, 1, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects RNG sample %s outside [0, 1)",
		(sample) => {
			const runtime = createNarrativeRuntime(() => 0, () => sample);

			expect(() => runtime.nextRandom()).toThrow(RangeError);
		},
	);
});