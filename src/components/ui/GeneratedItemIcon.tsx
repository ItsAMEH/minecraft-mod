/** Inventory icon that lazily creates and displays a saved AI-generated item image. */
"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

type GeneratedItemIconProps = { itemId: string; itemName: string; initialImage: string | null };

/**
 * Generates an icon when needed and keeps a stable square icon surface.
 * @param props Owned item identity, accessible name, and optional saved image.
 * @returns Square item artwork or a stable placeholder while generation is pending.
 * @sideEffects Requests item artwork and updates local image state.
 */
export default function GeneratedItemIcon({ itemId, itemName, initialImage }: GeneratedItemIconProps) {
	const [image, setImage] = useState(initialImage);

	useEffect(() => {
		if (image) return;
		let active = true;
		void fetch(`/api/artwork/item/${encodeURIComponent(itemId)}`, { method: "POST" })
			.then(async (response) => {
				const data = await response.json() as { image?: unknown };
				if (response.ok && typeof data.image === "string" && active) setImage(data.image);
			})
			.catch(() => undefined);
		return () => { active = false; };
	}, [image, itemId]);

	return (
		<div className="relative size-14 shrink-0 overflow-hidden rounded-md border border-slate-700 bg-slate-950">
			{image ? <Image src={image} alt={`${itemName} item icon`} fill unoptimized sizes="56px" className="object-cover" /> : <span aria-hidden="true" className="flex h-full items-center justify-center text-lg text-amber-300">✦</span>}
		</div>
	);
}