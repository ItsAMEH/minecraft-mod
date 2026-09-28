/** Signed-in identity display, sign-out control, and page navigation. */
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";

type AccountControlsProps = {
	username: string;
};

const navigationItems = [
	{ href: "/", label: "Front page" },
	{ href: "/characters", label: "Characters" },
	{ href: "/lobby", label: "Lobby" },
	{ href: "/active-campaigns", label: "Active campaigns" },
	{ href: "/tutorial", label: "Tutorial" },
] as const;

/**
 * Shows the account name, sign-out button, and primary page links.
 * @param username Current authenticated user's display name.
 * @returns Account and navigation controls.
 * @sideEffects Signs the user out when the sign-out button is clicked.
 */
export default function AccountControls({ username }: AccountControlsProps) {
	const pathname = usePathname();

	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between gap-4 rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-3">
				<p className="truncate text-sm text-slate-300">
					Signed in as <span className="font-semibold text-white">{username}</span>
				</p>
				<button
					type="button"
					onClick={() => void signOut({ callbackUrl: window.location.origin })}
					className="min-h-11 shrink-0 rounded-md border border-slate-700 px-3 text-xs font-bold uppercase tracking-widest text-slate-300 transition hover:border-amber-300/60 hover:text-amber-200"
				>
					Sign out
				</button>
			</div>

			<nav aria-label="Main navigation" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
				{navigationItems.map(({ href, label }) => {
					const isActive = pathname === href || (href === "/lobby" && pathname === "/join");

					return (
						<Link
							key={href}
							href={href}
							aria-current={isActive ? "page" : undefined}
							className={`flex items-center justify-center rounded-lg border px-3 py-2 text-xs font-bold uppercase tracking-wider transition ${
								isActive
									? "border-amber-300/60 bg-amber-300/10 text-amber-200"
									: "border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500 hover:text-white"
							}`}
						>
							{label}
						</Link>
					);
				})}
			</nav>
		</div>
	);
}
