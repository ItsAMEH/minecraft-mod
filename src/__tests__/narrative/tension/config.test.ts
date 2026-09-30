// src/__tests__/narrative/tension/config.test.ts
import { describe, expect, it } from "vitest";
import { DEFAULT_TENSION_CONFIG } from "@/lib/narrative/tension/config";

describe("DEFAULT_TENSION_CONFIG", () => {
	it("provides the documented defaults and coherent hysteresis thresholds", () => {
		expect(DEFAULT_TENSION_CONFIG.lambdaBase).toBe(0.003);
		expect(DEFAULT_TENSION_CONFIG.lambda0).toBe(0.002);
		expect(DEFAULT_TENSION_CONFIG.tMinSeconds).toBe(180);
		expect(DEFAULT_TENSION_CONFIG.refractoryBaseSeconds).toBe(60);
		expect(DEFAULT_TENSION_CONFIG.tensionEnter).toBeGreaterThan(
			DEFAULT_TENSION_CONFIG.tensionExit,
		);
	});
});