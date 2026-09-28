/** Shared Gemini image generation for campaign and character artwork. */
import { GoogleGenAI, Modality } from "@google/genai";

const maxArtworkBytes = 3_000_000;

/**
 * Converts image-provider failures into concise, actionable API errors.
 * @param error Unknown error returned by the Gemini SDK.
 * @returns User-facing message and HTTP status.
 */
export function classifyArtworkError(error: unknown): { message: string; status: number } {
	const providerMessage = error instanceof Error ? error.message : String(error);
	if (/RESOURCE_EXHAUSTED|\b429\b|quota exceeded/i.test(providerMessage)) {
		if (/limit\s*:\s*0|free[_ ]tier/i.test(providerMessage)) {
			return {
				message: "This project's current tier has zero quota for the selected image model. Image generation has a separate model-specific quota from text tokens. Enable billing for the API project's key or choose an image model with available quota in Google AI Studio, then retry.",
				status: 429,
			};
		}
		return {
			message: "The image-generation quota for this project or model is temporarily exhausted. Check its image-model rate limits in Google AI Studio before retrying.",
			status: 429,
		};
	}
	console.error("Gemini artwork provider error:", error);
	return { message: "Image generation failed. Check the server logs and Gemini API configuration.", status: 502 };
}

/**
 * Generates one image and returns a data URL suitable for persisted SQLite text fields.
 * @param prompt Subject and visual direction for the image.
 * @param framing Intended image composition.
 * @returns Generated PNG, JPEG, or WebP as a base64 data URL.
 * @throws Error when configuration, provider output, or output size is invalid.
 * @sideEffects Sends a request to the configured Gemini image model.
 */
export async function generateArtwork(
	prompt: string,
	framing: "portrait" | "square" | "landscape",
): Promise<string> {
	const apiKey = process.env.GEMINI_API_KEY;
	if (!apiKey) {
		throw new Error("GEMINI_API_KEY is not configured.");
	}

	const imagePrompt = `${prompt}\n\nCreate a polished fantasy role-playing game illustration, clear focal subject, painterly hand-crafted game art, rich material detail, dramatic but readable lighting, no words, letters, labels, borders, UI, or watermark. Composition: ${framing}.`;
	const client = new GoogleGenAI({ apiKey });
	const response = await client.models.generateContent({
		model: process.env.GEMINI_IMAGE_MODEL ?? "gemini-2.5-flash-image",
		contents: imagePrompt,
		config: { responseModalities: [Modality.IMAGE] },
	});
	const image = response.candidates
		?.flatMap((candidate) => candidate.content?.parts ?? [])
		.find((part) => typeof part.inlineData?.data === "string" && typeof part.inlineData.mimeType === "string")	
		?.inlineData;
	if (!image?.data || !image.mimeType || !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType)) {
		throw new Error("The image model did not return a supported image.");
	}
	if (Buffer.from(image.data, "base64").byteLength > maxArtworkBytes) {
		throw new Error("The generated image is larger than the supported storage limit.");
	}
	return `data:${image.mimeType};base64,${image.data}`;
}