/** Client interaction for username and conditional admin-password sign-in. */
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { getProviders, signIn } from "next-auth/react";

type SignInFormProps = {
	adminUsername: string;
	callbackUrl: string;
};

/**
 * Shows one username input and reveals the admin password input on an exact match.
 * @param adminUsername Privileged username recognized by the server.
 * @param callbackUrl Destination after successful sign-in.
 * @returns Interactive Auth.js credentials form and optional Google sign-in.
 * @sideEffects Starts an Auth.js session when the submitted credentials are valid.
 */
export default function SignInForm({ adminUsername, callbackUrl }: SignInFormProps) {
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [googleAvailable, setGoogleAvailable] = useState(false);
	const normalizedUsername = username.trim();
	const isAdminUsername = normalizedUsername === adminUsername;

	useEffect(() => {
		let active = true;
		void getProviders().then((providers) => {
			if (active) {
				setGoogleAvailable(Boolean(providers?.google));
			}
		}).catch(() => {
			if (active) {
				setGoogleAvailable(false);
			}
		});
		return () => {
			active = false;
		};
	}, []);

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!normalizedUsername || (isAdminUsername && !password) || isSubmitting) {
			return;
		}

		setError(null);
		setIsSubmitting(true);
		try {
			const result = await signIn("credentials", {
				username: normalizedUsername,
				password: isAdminUsername ? password : "",
				redirect: false,
				callbackUrl,
			});
			if (!result || result.error || !result.url) {
				setError("Sign-in failed. Check the username and, for the admin account, its password.");
				return;
			}
			window.location.assign(result.url);
		} catch {
			setError("Sign-in is temporarily unavailable. Please try again.");
		} finally {
			setIsSubmitting(false);
		}
	}

	function handleUsernameChange(value: string) {
		setUsername(value);
		if (value.trim() !== adminUsername) {
			setPassword("");
		}
		setError(null);
	}

	return (
		<div className="mt-7">
			{googleAvailable ? (
				<>
					<button
						type="button"
						onClick={() => void signIn("google", { callbackUrl })}
						className="flex min-h-12 w-full items-center justify-center rounded-lg border border-slate-700 bg-slate-950/50 px-4 text-sm font-semibold text-slate-100 transition hover:border-slate-500 hover:bg-slate-950"
					>
						Continue with Google
					</button>
					<div className="my-6 flex items-center gap-3 text-xs uppercase tracking-widest text-slate-500">
						<span className="h-px flex-1 bg-slate-700" />
						<span>or</span>
						<span className="h-px flex-1 bg-slate-700" />
					</div>
				</>
			) : null}

			<form onSubmit={handleSubmit} className="space-y-4">
				<div>
					<label htmlFor="username" className="mb-2 block text-sm font-semibold text-slate-100">Username</label>
					<input
						id="username"
						name="username"
						type="text"
						value={username}
						onChange={(event) => handleUsernameChange(event.target.value)}
						autoComplete="username"
						list="known-usernames"
						required
						className="min-h-12 w-full rounded-lg border border-slate-700 bg-slate-950 px-4 text-base text-white outline-none transition focus:border-amber-300 focus:ring-2 focus:ring-amber-300/20"
					/>
					<datalist id="known-usernames"><option value={adminUsername} /></datalist>
				</div>

				<div
					aria-hidden={!isAdminUsername}
					className={`grid overflow-hidden transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none ${isAdminUsername ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
				>
					{isAdminUsername ? (
						<div className="min-h-0 overflow-hidden">
							<div className="pb-1">
								<label htmlFor="admin-password" className="mb-2 block text-sm font-semibold text-slate-100">Admin password</label>
								<input
									id="admin-password"
									name="password"
									type="password"
									value={password}
									onChange={(event) => setPassword(event.target.value)}
									autoComplete="current-password"
									required
									className="min-h-12 w-full rounded-lg border border-slate-700 bg-slate-950 px-4 text-base text-white outline-none transition focus:border-amber-300 focus:ring-2 focus:ring-amber-300/20"
								/>
							</div>
						</div>
					) : null}
				</div>

				{error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
				<button
					type="submit"
					disabled={isSubmitting || !normalizedUsername || (isAdminUsername && !password)}
					className="min-h-12 w-full rounded-lg bg-amber-300 px-4 text-sm font-bold uppercase tracking-widest text-slate-950 transition hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
				>
					{isSubmitting ? "Signing in..." : "Sign in"}
				</button>
			</form>
		</div>
	);
}