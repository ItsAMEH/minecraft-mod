/** Client-side invite-code gateway for private campaign lobbies. */
"use client";

import { FormEvent, useState } from "react";
import { verifyInviteCode } from "@/app/actions/campaignActions";

/**
 * Accepts an invite code and reports verification errors inline.
 * @returns Responsive invite-code form.
 */
export default function JoinPage() {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);

  /**
   * Submits the code to the server action while preserving the current page.
   * @param event Browser form submission event.
   * @returns Promise resolved after verification or error rendering.
   * @sideEffects May navigate through the server action on valid codes.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsChecking(true);

    try {
      const result = await verifyInviteCode(code);
      setError(result.error ?? null);
    } catch {
      setError("We could not verify that invite code. Please try again.");
    } finally {
      setIsChecking(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-slate-100 sm:px-6">
      <section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-7 shadow-2xl shadow-black/30 sm:p-9">
        <div className="mb-8 text-center">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.3em] text-amber-300">
            Private lobby
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-white">
            Join your party
          </h1>
          <p className="mt-3 text-sm leading-6 text-slate-400">
            Enter the six-character code shared by your Dungeon Master.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label
              htmlFor="invite-code"
              className="mb-2 block text-sm font-medium text-slate-200"
            >
              6-Digit Invite Code
            </label>
            <input
              id="invite-code"
              name="code"
              type="text"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              required
              minLength={6}
              maxLength={6}
              pattern="[A-Z0-9]{6}"
              autoComplete="off"
              placeholder="AB12CD"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-4 text-center text-2xl font-semibold tracking-[0.35em] text-white outline-none transition placeholder:text-slate-700 focus:border-amber-300 focus:ring-2 focus:ring-amber-300/20"
            />
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-red-400/30 bg-red-950/40 px-4 py-3 text-sm text-red-200"
            >
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={isChecking}
            className="w-full rounded-lg bg-amber-300 px-5 py-3.5 text-sm font-bold uppercase tracking-[0.2em] text-slate-950 transition hover:bg-amber-200 focus:outline-none focus:ring-2 focus:ring-amber-300 focus:ring-offset-2 focus:ring-offset-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isChecking ? "Checking..." : "Join"}
          </button>
        </form>
      </section>
    </main>
  );
}
