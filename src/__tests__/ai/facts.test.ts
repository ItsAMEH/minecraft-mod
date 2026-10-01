// src/__tests__/ai/facts.test.ts
import { describe, expect, it } from "vitest";
import { parseFactLedger } from "@/lib/ai/facts";

describe("parseFactLedger", () => {
	it("returns the full narrative and no facts when no block is present", () => {
		const result = parseFactLedger("The door creaks open.");

		expect(result).toEqual({ narrative: "The door creaks open.", newFacts: [], resolvedFactIds: [] });
	});

	it("extracts valid new facts and resolved IDs, stripping the block from the narrative", () => {
		const response = [
			"The door creaks open.",
			"```pinned-facts-json",
			JSON.stringify({
				newFacts: [
					{ what: "Captain Voss hid the gate key in the well", who: ["Captain Voss"], when: "before the party arrived", where: "the courtyard well", why: "to keep it from bandits", permanent: false },
				],
				resolvedFactIds: ["FACT_OLD_1"],
			}),
			"```",
		].join("\n");

		const result = parseFactLedger(response);

		expect(result.narrative).toBe("The door creaks open.");
		expect(result.resolvedFactIds).toEqual(["FACT_OLD_1"]);
		expect(result.newFacts).toEqual([
			{
				what: "Captain Voss hid the gate key in the well",
				who: ["Captain Voss"],
				whenLabel: "before the party arrived",
				whereLabel: "the courtyard well",
				why: "to keep it from bandits",
				permanent: false,
			},
		]);
	});

	it("drops a fact missing a required field instead of throwing", () => {
		const response = [
			"```pinned-facts-json",
			JSON.stringify({ newFacts: [{ what: "Incomplete fact", who: [] }], resolvedFactIds: [] }),
			"```",
		].join("\n");

		const result = parseFactLedger(response);

		expect(result.newFacts).toEqual([]);
	});

	it("tolerates malformed JSON by returning no facts", () => {
		const response = "```pinned-facts-json\nnot json\n```";

		const result = parseFactLedger(response);

		expect(result.newFacts).toEqual([]);
		expect(result.resolvedFactIds).toEqual([]);
	});
});
