// src/__tests__/narrative/events/registry.test.ts
import { describe, expect, it } from "vitest";
import { EventRegistry, type DynamicEvent } from "@/lib/narrative/events/registry";

/** Creates a dynamic event with controllable predicate fields. */
function makeEvent(id: string, overrides: Partial<DynamicEvent> = {}): DynamicEvent {
	return {
		id,
		category: "omen",
		minLevel: 1,
		baseIntensity: 2,
		requiredTags: ["night"],
		forbiddenFactIds: ["PEACE_TREATY"],
		promptFragment: "A distant bell rings.",
		weight: 1,
		cooldownSeconds: 60,
		...overrides,
	};
}

describe("EventRegistry", () => {
	it("filters level, required tags, and forbidden active facts", async () => {
		const registry = new EventRegistry();
		await registry.register(makeEvent("A"));
		await registry.register(makeEvent("B", { requiredTags: ["storm"] }));
		await registry.register(makeEvent("C", { minLevel: 5, forbiddenFactIds: [] }));

		const eligible = await registry.eligible(3, ["night"], []);
		expect(eligible.map((event) => event.id)).toEqual(["A"]);
		expect(await registry.eligible(3, ["night"], ["PEACE_TREATY"])).toEqual([]);
	});

	it("replaces events, returns defensive copies, and unregisters safely", async () => {
		const registry = new EventRegistry();
		await registry.register(makeEvent("A"));
		const [event] = await registry.eligible(1, ["night"], []);
		event.requiredTags.push("mutated");
		expect((await registry.eligible(1, ["night"], []))[0].requiredTags).toEqual(["night"]);
		await registry.register(makeEvent("A", { promptFragment: "Updated." }));
		expect((await registry.eligible(1, ["night"], []))[0].promptFragment).toBe("Updated.");
		expect(await registry.unregister("A")).toBe(true);
		expect(await registry.unregister("missing")).toBe(false);
	});
});