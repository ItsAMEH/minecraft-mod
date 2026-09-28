/** Portrait preview and image-generation controls embedded in character creation. */
"use client";

import Image from "next/image";
import { useState } from "react";

/**
 * Resizes the generated portrait to keep server-action form payloads compact.
 * @param sourceDataUrl Generated image returned by the artwork endpoint.
 * @returns JPEG portrait data URL with a maximum 768-pixel edge.
 * @sideEffects Decodes the image and draws it into a browser canvas.
 */
async function compressPortrait(sourceDataUrl: string): Promise<string> {
	const sourceImage = new window.Image();
	sourceImage.src = sourceDataUrl;
	await new Promise<void>((resolve, reject) => {
		sourceImage.onload = () => resolve();
		sourceImage.onerror = () => reject(new Error("The generated portrait could not be decoded."));
	});
	const scale = Math.min(1, 768 / Math.max(sourceImage.naturalWidth, sourceImage.naturalHeight));
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(sourceImage.naturalWidth * scale));
	canvas.height = Math.max(1, Math.round(sourceImage.naturalHeight * scale));
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Portrait compression is not available in this browser.");
	context.drawImage(sourceImage, 0, 0, canvas.width, canvas.height);
	return canvas.toDataURL("image/jpeg", 0.76);
}

/**
 * Renders the portrait preview, visual-description prompt, and form payload fields.
 * @returns Portrait composer controls and hidden character-creation fields.
 * @sideEffects Calls the authenticated portrait endpoint and updates local preview state.
 */
export default function CharacterPortraitComposer() {
	const [prompt, setPrompt] = useState("");
	const [portrait, setPortrait] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isGenerating, setIsGenerating] = useState(false);

	/** Generates and compresses an image from the current appearance prompt. */
	async function generatePortrait() {
		setIsGenerating(true);
		setError(null);
		try {
			const response = await fetch("/api/artwork/portrait", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ prompt }),
			});
			const data = await response.json() as { image?: unknown; error?: unknown };
			if (!response.ok || typeof data.image !== "string") {
				throw new Error(typeof data.error === "string" ? data.error : "Portrait generation failed.");
			}
			setPortrait(await compressPortrait(data.image));
		} catch (generationError) {
			setError(generationError instanceof Error ? generationError.message : "Portrait generation failed.");
		} finally {
			setIsGenerating(false);
		}
	}

	return (
		<section className="space-y-4">
			<div className="relative mx-auto aspect-[3/4] w-full max-w-xs overflow-hidden rounded-lg border border-amber-200/20 bg-slate-950">
				{portrait ? <Image src={portrait} alt="Generated character portrait" fill unoptimized sizes="320px" className="object-cover" /> : (
					<div className="flex h-full items-center justify-center px-8 text-center text-sm text-slate-500">Your portrait will appear here</div>
				)}
			</div>
			<input type="hidden" name="portraitDataUrl" value={portrait} />
			<input type="hidden" name="portraitPrompt" value={prompt} />
			<div>
				<label htmlFor="portraitPromptInput" className="mb-2 block text-sm font-medium text-slate-200">Describe your character&apos;s appearance</label>
				<textarea id="portraitPromptInput" value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={800} rows={3} placeholder="A scarred elven swordmaster with silver hair, travel-worn midnight armor, and a calm, watchful expression" className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-sm leading-6 text-slate-100 outline-none placeholder:text-slate-600 focus:border-amber-300" />
				<div className="mt-3 flex items-center justify-between gap-3">
					<p className="text-xs text-slate-500">Generated artwork is saved with this character.</p>
					<button type="button" onClick={() => void generatePortrait()} disabled={isGenerating || prompt.trim().length < 8} className="shrink-0 rounded-lg border border-amber-300/60 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-amber-200 hover:bg-amber-300 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-50">{isGenerating ? "Painting..." : portrait ? "Regenerate" : "Generate portrait"}</button>
				</div>
				{error ? <p role="alert" className="mt-2 text-sm text-red-300">{error}</p> : null}
			</div>
		</section>
	);
}