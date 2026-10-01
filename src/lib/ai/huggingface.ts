/** Server-side streaming chat adapter for Hugging Face Inference Providers. */

export type HuggingFaceChatMessage = {
	role: "system" | "user" | "assistant";
	content: string;
};

type HuggingFaceChatRequest = {
	token: string;
	model: string;
	messages: HuggingFaceChatMessage[];
	signal?: AbortSignal;
};

const doneMarker = Symbol("hugging-face-stream-done");

/** Provider HTTP error without retaining response bodies or other sensitive details. */
export class HuggingFaceChatError extends Error {
	/** HTTP status returned by Hugging Face. */
	readonly status: number;

	/**
	 * Creates a status-only provider error.
	 * @param status HTTP response status.
	 */
	constructor(status: number) {
		super(`Hugging Face inference returned HTTP ${status}.`);
		this.name = "HuggingFaceChatError";
		this.status = status;
	}
}

/**
 * Opens a streamed OpenAI-compatible chat completion from Hugging Face.
 * @param request Server token, model ID, conversation messages, and optional request signal.
 * @returns An async iterator yielding generated text deltas.
 * @throws HuggingFaceChatError when the provider returns a non-success status.
 * @sideEffects Sends the conversation to Hugging Face Inference Providers.
 */
export async function createHuggingFaceChatStream(
	request: HuggingFaceChatRequest,
): Promise<AsyncGenerator<string, void, unknown>> {
	const response = await fetch("https://router.huggingface.co/v1/chat/completions", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${request.token}`,
			"Content-Type": "application/json",
			Accept: "text/event-stream",
		},
		body: JSON.stringify({
			model: request.model,
			messages: request.messages,
			stream: true,
		}),
		signal: request.signal,
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new HuggingFaceChatError(response.status);
	}
	if (!response.body) {
		throw new Error("Hugging Face returned an empty chat stream.");
	}
	return readTextDeltas(response.body);
}

/**
 * Detects provider rate-limit responses so callers can avoid immediate retries.
 * @param error Unknown request or provider failure.
 * @returns True when Hugging Face returned HTTP 429.
 */
export function isHuggingFaceRateLimitError(error: unknown): boolean {
	return error instanceof HuggingFaceChatError && error.status === 429;
}

/**
 * Identifies transient failures that may succeed on one retry.
 * @param error Unknown request or provider failure.
 * @returns True for transport failures, timeouts, and provider server errors.
 */
export function shouldRetryHuggingFaceError(error: unknown): boolean {
	return !(error instanceof HuggingFaceChatError) || error.status === 408 || error.status >= 500;
}

/**
 * Converts provider errors into stable user-facing messages.
 * @param error Unknown request or provider failure.
 * @returns Concise message and HTTP status; provider response bodies are not exposed.
 */
export function classifyHuggingFaceError(error: unknown): { message: string; status: number } {
	if (error instanceof HuggingFaceChatError) {
		if (error.status === 401 || error.status === 403) {
			return { message: "Hugging Face rejected the server token. Verify HF_TOKEN has Inference Providers access.", status: 502 };
		}
		if (error.status === 429) {
			return { message: "Hugging Face inference is rate limited. Check provider availability and try again shortly.", status: 429 };
		}
	}
	if (error instanceof Error && (error.name === "AbortError" || /did not start responding/i.test(error.message))) {
		return { message: "Hugging Face did not start responding in time. Please try again shortly.", status: 504 };
	}
	return { message: "The Dungeon Master is temporarily unavailable. Please try again shortly.", status: 502 };
}

/**
 * Decodes OpenAI-compatible server-sent events into text deltas.
 * @param body Response body from the chat completion endpoint.
 * @returns Text fragments in arrival order.
 */
async function* readTextDeltas(body: ReadableStream<Uint8Array>): AsyncGenerator<string, void, unknown> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (true) {
			const { value, done } = await reader.read();
			buffer += decoder.decode(value, { stream: !done });
			const frames = buffer.split(/\r?\n\r?\n/);
			buffer = frames.pop() ?? "";
			for (const frame of frames) {
				const delta = parseEventFrame(frame);
				if (delta === doneMarker) {
					return;
				}
				if (delta) {
					yield delta;
				}
			}
			if (done) {
				if (buffer.trim()) {
					const delta = parseEventFrame(buffer);
					if (delta !== doneMarker && delta) {
						yield delta;
					}
				}
				return;
			}
		}
	} finally {
		reader.releaseLock();
	}
}

/** Parses one SSE frame, ignoring non-data events and empty deltas. */
function parseEventFrame(frame: string): string | typeof doneMarker {
	const payload = frame
		.split(/\r?\n/)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).replace(/^ /, ""))
		.join("\n")
		.trim();
	if (!payload) {
		return "";
	}
	if (payload === "[DONE]") {
		return doneMarker;
	}

	let event: { choices?: Array<{ delta?: { content?: unknown } }> };
	try {
		event = JSON.parse(payload) as typeof event;
	} catch {
		throw new Error("Hugging Face returned an invalid chat stream event.");
	}
	const content = event.choices?.[0]?.delta?.content;
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.map((part) => part && typeof part === "object" && "text" in part && typeof part.text === "string" ? part.text : "")
			.join("");
	}
	return "";
}