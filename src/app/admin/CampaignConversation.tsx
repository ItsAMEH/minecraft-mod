/** Expandable, lazy-loaded campaign transcript for the admin directory. */
"use client";

import { useState, type SyntheticEvent } from "react";
import { formatPlayerInputForDisplay } from "@/lib/ai/playerInput";

type ConversationMessage = {
	id: string;
	role: string;
	content: string;
	speakerName: string | null;
	timestamp: string;
};

type CampaignConversationProps = {
	campaignId: string;
	messageCount: number;
};

/**
 * Loads and displays every message for one campaign when its disclosure is opened.
 * @param campaignId Campaign whose full transcript to request.
 * @param messageCount Total transcript messages, displayed before loading.
 * @returns Native expandable transcript with loading and error states.
 * @sideEffects Fetches the admin-only transcript endpoint on first expansion.
 */
export default function CampaignConversation({ campaignId, messageCount }: CampaignConversationProps) {
	const [messages, setMessages] = useState<ConversationMessage[] | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function loadConversation() {
		if (messages || isLoading) {
			return;
		}

		setIsLoading(true);
		setError(null);
		try {
			const response = await fetch(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/messages`);
			if (!response.ok) {
				throw new Error("The campaign conversation could not be loaded.");
			}
			const result = await response.json() as { messages?: ConversationMessage[] };
			if (!Array.isArray(result.messages)) {
				throw new Error("The campaign conversation response was invalid.");
			}
			setMessages(result.messages);
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : "The campaign conversation could not be loaded.");
		} finally {
			setIsLoading(false);
		}
	}

	function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
		if (event.currentTarget.open) {
			void loadConversation();
		}
	}

	return (
		<details onToggle={handleToggle} className="border-t border-slate-800 pt-3">
			<summary className="cursor-pointer text-sm font-semibold text-amber-200 hover:text-amber-100">
				View full conversation ({messageCount} messages)
			</summary>
			<div className="mt-4">
				{isLoading ? <p role="status" className="text-sm text-slate-400">Loading conversation…</p> : null}
				{error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
				{messages ? messages.length > 0 ? (
					<ol className="divide-y divide-slate-800 border-y border-slate-800">
						{messages.map((message) => (
							<li key={message.id} className="py-4">
								<div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
									<p className="text-xs font-bold uppercase tracking-wider text-amber-200">
										{message.speakerName || message.role}
										<span className="ml-2 font-normal text-slate-500">{message.role}</span>
									</p>
									<time dateTime={message.timestamp} className="text-xs text-slate-500">
										{new Date(message.timestamp).toLocaleString()}
									</time>
								</div>
								<p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-300">
									{message.role === "user" ? formatPlayerInputForDisplay(message.content) : message.content}
								</p>
							</li>
						))}
					</ol>
				) : <p className="text-sm text-slate-500">This campaign has no messages.</p> : null}
			</div>
		</details>
	);
}