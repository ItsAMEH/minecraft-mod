/** Custom sign-in page with a password prompt that appears for the admin username. */
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import SignInForm from "./SignInForm";

type SignInPageProps = {
	searchParams: Promise<{ callbackUrl?: string }>;
};

/**
 * Renders the custom Auth.js sign-in flow.
 * @param searchParams Auth.js callback destination, if one was requested.
 * @returns The sign-in form for signed-out visitors.
 * @sideEffects Reads the current Auth.js session.
 */
export default async function SignInPage({ searchParams }: SignInPageProps) {
	const session = await getServerSession(authOptions);
	if (session?.user?.id) {
		redirect("/");
	}

	const { callbackUrl } = await searchParams;
	const adminUsername = process.env.ADMIN_USERNAME?.trim() || "iiluvmemo-admin";

	return (
		<main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-slate-100">
			<section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-7 shadow-2xl shadow-black/30 sm:p-9">
				<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">The Dungeon Master</p>
				<h1 className="mt-3 text-3xl font-semibold text-white">Sign in</h1>
				<p className="mt-2 text-sm text-slate-400">Return to your campaigns and characters.</p>
				<SignInForm adminUsername={adminUsername} callbackUrl={callbackUrl || "/"} />
			</section>
		</main>
	);
}