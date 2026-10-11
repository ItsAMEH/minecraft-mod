import { describe, expect, it } from "vitest";
import type { LlmClient } from "@/lib/narrative/llm/client";
import { realizeEventText } from "@/lib/narrative/director/event-realization";
import type { DynamicEvent } from "@/lib/narrative/events/registry";

class SequenceLlm implements LlmClient {
	calls = 0;

	constructor(private readonly responses: Array<string | Error>) {}

	async complete(): Promise<string> {
		const response = this.responses[this.calls] ?? this.responses[this.responses.length - 1];
		this.calls += 1;
		if (response instanceof Error) {
			throw response;
		}
		return response ?? "";
	}
}

const event: DynamicEvent = {
	id: "distant-bell",
	category: "omen",
	minLevel: 0,
	baseIntensity: 1,
	requiredTags: [],
	forbiddenFactIds: [],
	promptFragment: "A distant bell rings from the fog.",
	weight: 1,
	cooldownSeconds: 60,
};

const input = {
	narrativeText: "The party crosses the ridge.",
	event,
	location: "North road",
	entities: ["Ari", "Bram"],
	phase: "BUILD_UP" as const,
};

describe("event realization", () => {
	it("returns trimmed, schema-valid realized text", async () => {
		const llm = new SequenceLlm(['{"eventText":"  A bell answers from the fog, though no tower is visible.  "}']);

		await expect(realizeEventText(llm, input))
			.resolves.toBe("A bell answers from the fog, though no tower is visible.");
		expect(llm.calls).toBe(1);
	});

	it("returns null after invalid JSON and schema output so the caller can use the seed", async () => {
		const llm = new SequenceLlm(["not json", '{"eventText":""}']);

		await expect(realizeEventText(llm, input)).resolves.toBeNull();
		expect(llm.calls).toBe(2);
	});

	it("returns null on provider failure without retrying a provider's exhausted policy", async () => {
		const llm = new SequenceLlm([new Error("provider unavailable")]);

		await expect(realizeEventText(llm, input)).resolves.toBeNull();
		expect(llm.calls).toBe(1);
	});
});
