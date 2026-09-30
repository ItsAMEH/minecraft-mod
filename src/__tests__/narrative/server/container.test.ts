// src/__tests__/narrative/server/container.test.ts
import { describe, expect, it } from "vitest";
import { getDirector } from "@/lib/narrative/server/container";

describe("getDirector", () => {
	it("validates all server configuration before attempting session I/O", async () => {
		await expect(getDirector("SESSION_A", "USER_A", {})).rejects.toThrow("NARRATIVE_LLM_API_KEY");
	});
});