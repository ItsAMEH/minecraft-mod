/** Campaign card that lazily generates and displays saved campaign environment art. */
"use client";

import { useEffect, useState, type ReactNode } from "react";

type CampaignCardArtworkProps = {
	campaignId: string;
	initialImage: string | null;
	children: ReactNode;
};

/**
 * Loads campaign art once when an active campaign card enters the page.
 * @param props Campaign ID, an optional saved image, and server-rendered card content.
 * @returns Campaign card content with a generated background when available.
 * @sideEffects Requests campaign artwork and updates local image state.
 */
export default function CampaignCardArtwork({ campaignId, initialImage, children }: CampaignCardArtworkProps) {
	const [image, setImage] = useState(initialImage);

	useEffect(() => {
		if (image) return;
		let active = true;
		void fetch(`/api/artwork/campaign/${encodeURIComponent(campaignId)}`, { method: "POST" })
			.then(async (response) => {
				const data = await response.json() as { image?: unknown };
				if (response.ok && typeof data.image === "string" && active) setImage(data.image);
			})
			.catch(() => undefined);
		return () => { active = false; };
	}, [campaignId, image]);

	return (
		<article className="relative isolate overflow-hidden rounded-lg border border-slate-700 bg-slate-950 p-5" style={image ? { backgroundImage: `linear-gradient(90deg, rgba(2,6,23,.96), rgba(2,6,23,.76) 58%, rgba(2,6,23,.3)), url("${image}")`, backgroundPosition: "center", backgroundSize: "cover" } : undefined}>
			{children}
		</article>
	);
}