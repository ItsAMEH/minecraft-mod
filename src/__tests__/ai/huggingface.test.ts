import { afterEach, describe, expect, it, vi } from "vitest";
import { createHuggingFaceChatStream, HuggingFaceChatError } from "@/lib/ai/huggingface";

describe("Hugging Face chat stream", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("decodes fragmented SSE events into text deltas", async () => {
		const encoder = new TextEncoder();
		const responseText = [
			'data: {"choices":[{"delta":{"content":"A bell "}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"rings."}}]}\n\n',
			"data: [DONE]\n\n",
		].join("");
		const bytes = encoder.encode(responseText);
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes.slice(0, 17));
				controller.enqueue(bytes.slice(17, 83));
				controller.enqueue(bytes.slice(83));
				controller.close();
			},
		});
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body));
		const messages = [{ role: "user" as const, content: "Continue." }];
		const stream = await createHuggingFaceChatStream({ token: "test-token", model: "test-model", messages });
		const deltas: string[] = [];
		for await (const delta of stream) {
			deltas.push(delta);
		}

		expect(deltas.join("")).toBe("A bell rings.");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://router.huggingface.co/v1/chat/completions",
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
				body: JSON.stringify({ model: "test-model", messages, stream: true }),
			}),
		);
	});

	it("does not expose provider response details for rejected tokens", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("secret provider details", { status: 401 }));

		await expect(createHuggingFaceChatStream({
			token: "invalid-token",
			model: "test-model",
			messages: [],
		})).rejects.toBeInstanceOf(HuggingFaceChatError);
		await expect(createHuggingFaceChatStream({
			token: "invalid-token",
			model: "test-model",
			messages: [],
		})).rejects.not.toThrow("secret provider details");
	});
});