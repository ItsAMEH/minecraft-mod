import { describe, expect, it } from "vitest";
import type { DynamicEvent, EventCategory } from "@/lib/narrative/events/registry";
import {
	DEFAULT_VARIETY_CONFIG,
	varietyModifier,
	type RecentEventSummary,
} from "@/lib/narrative/pacing/variety";

function makeEvent(id: string, category: EventCategory): DynamicEvent {
	return {
		id,
		category,
		minLevel: 1,
		baseIntensity: 1,
		requiredTags: [],
		forbiddenFactIds: [],
		promptFragment: id,
		weight: 1,
		cooldownSeconds: 0,
	};
}

function recent(id: string, category: EventCategory, storyTurn: number): RecentEventSummary {
	return { id, category, intensity: 1, storyTurn };
}

describe("varietyModifier", () => {
	it("penalizes repeated categories by the square recency rule", () => {
		const event = makeEvent("NEW", "omen");
		expect(varietyModifier(event, [recent("OLD", "omen", 1)])).toBe(0.25);
		expect(varietyModifier(event, [recent("OLD_1", "omen", 1), recent("OLD_2", "omen", 2)]))
			.toBeCloseTo(1 / 9);
	});

	it("excludes the same event within the recent window", () => {
		expect(varietyModifier(makeEvent("REPEAT", "social"), [recent("REPEAT", "social", 1)])).toBe(0);
	});

	it("blocks same-category back-to-back picks only when another category is eligible", () => {
		const candidate = makeEvent("NEXT_OMEN", "omen");
		const other = makeEvent("SOCIAL", "social");
		const previous = [recent("LAST_OMEN", "omen", 1)];

		expect(varietyModifier(candidate, previous, DEFAULT_VARIETY_CONFIG, [candidate, other])).toBe(0);
		expect(varietyModifier(candidate, previous, DEFAULT_VARIETY_CONFIG, [candidate])).toBe(0.25);
	});

	it("applies the hostile cap to combat while retaining other categories", () => {
		const recentEvents = [
			recent("C1", "combat", 1),
			recent("S1", "social", 2),
			recent("C2", "combat", 3),
			recent("O1", "omen", 4),
		];

		expect(varietyModifier(makeEvent("C3", "combat"), recentEvents)).toBe(0);
		expect(varietyModifier(makeEvent("DISCOVERY", "discovery"), recentEvents)).toBe(1);
	});
});
