// src/__tests__/narrative/route.test.ts
import { describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/narrative/turn/route";

vi.mock("next-auth", () => ({
	getServerSession: async () => null,
}));

describe("narrative turn POST", () => {
	it("returns 400 for malformed JSON without invoking the director", async () => {
		const request = new Request("http://localhost/api/narrative/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{",
		});
		const response = await POST(request);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "Request body must contain valid JSON" });
	});

	it("returns 400 for a body rejected by the Zod request schema", async () => {
		const request = new Request("http://localhost/api/narrative/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId: "", inputType: "WRITTEN_NARRATIVE", content: "", tick: -1 }),
		});
		const response = await POST(request);

		expect(response.status).toBe(400);
	});

	it("returns 401 for a valid request without an authenticated session", async () => {
		const request = new Request("http://localhost/api/narrative/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				sessionId: "SESSION_A",
				inputType: "WRITTEN_NARRATIVE",
				content: "I inspect the door.",
				tick: 1,
			}),
		});
		const response = await POST(request);

		expect(response.status).toBe(401);
	});
});