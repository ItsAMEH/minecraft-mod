/** Character creation form for new player adventurers. */
import { createCharacter } from "@/app/actions/createCharacter";
import CharacterPortraitComposer from "@/components/ui/CharacterPortraitComposer";

const attributes = [
  { name: "strength", label: "Strength", shortLabel: "STR" },
  { name: "dexterity", label: "Dexterity", shortLabel: "DEX" },
  { name: "constitution", label: "Constitution", shortLabel: "CON" },
  { name: "intelligence", label: "Intelligence", shortLabel: "INT" },
  { name: "wisdom", label: "Wisdom", shortLabel: "WIS" },
  { name: "charisma", label: "Charisma", shortLabel: "CHA" },
] as const;

/**
 * Renders validated name, class, and ability-score inputs.
 * @returns Character creation page.
 */
export default function CreateCharacterPage() {
  return (
    <main className="min-h-screen w-full bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-3xl">
        <header className="mb-10 border-b border-amber-200/15 pb-6">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.3em] text-amber-300">
            The threshold
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            Create your adventurer
          </h1>
          <p className="mt-4 max-w-xl text-base leading-7 text-slate-400">
            Define the hero who will step into the world. Your choices become the foundation of the journey ahead.
          </p>
        </header>

        <form
          action={createCharacter}
          className="space-y-8 rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl shadow-black/20 sm:p-8"
        >
          <section className="grid gap-6 sm:grid-cols-2">
            <div>
              <label
                htmlFor="name"
                className="mb-2 block text-sm font-medium text-slate-200"
              >
                Character Name
              </label>
              <input
                id="name"
                name="name"
                type="text"
                required
                placeholder="Aelar Nightbloom"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-amber-300 focus:ring-2 focus:ring-amber-300/20"
              />
            </div>

            <div>
              <label
                htmlFor="class"
                className="mb-2 block text-sm font-medium text-slate-200"
              >
                Class
              </label>
              <input
                id="class"
                name="class"
                type="text"
                required
                placeholder="Ranger"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-amber-300 focus:ring-2 focus:ring-amber-300/20"
              />
            </div>
          </section>

          <section className="border-t border-slate-800 pt-8">
            <div className="mb-5">
              <h2 className="text-xl font-semibold text-white">Character portrait</h2>
              <p className="mt-1 text-sm text-slate-400">Describe their appearance and generate a saved portrait.</p>
            </div>
            <CharacterPortraitComposer />
          </section>

          <section>
            <label htmlFor="description" className="mb-2 block text-sm font-medium text-slate-200">
              Character concept
            </label>
            <textarea
              id="description"
              name="description"
              maxLength={500}
              rows={3}
              placeholder="Optional: a former royal scout who protects isolated villages"
              className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-slate-100 outline-none placeholder:text-slate-600 focus:border-amber-300 focus:ring-2 focus:ring-amber-300/20"
            />
            <p className="mt-2 text-xs text-slate-500">Leave this blank and the Dungeon Master will derive a concept from the campaign plot.</p>
          </section>

          <section>
            <div className="mb-4">
              <h2 className="text-xl font-semibold text-white">Ability scores</h2>
              <p className="mt-1 text-sm text-slate-400">Choose a value from 1 to 20 for each attribute.</p>
            </div>

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              {attributes.map((attribute) => (
                <div
                  key={attribute.name}
                  className="rounded-xl border border-slate-800 bg-slate-950/70 p-4"
                >
                  <label
                    htmlFor={attribute.name}
                    className="flex items-center justify-between text-sm font-medium text-slate-300"
                  >
                    <span>{attribute.label}</span>
                    <span className="text-xs font-semibold tracking-widest text-amber-300">
                      {attribute.shortLabel}
                    </span>
                  </label>
                  <input
                    id={attribute.name}
                    name={attribute.name}
                    type="number"
                    min="1"
                    max="20"
                    required
                    defaultValue="10"
                    className="mt-3 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-3 text-center text-xl font-semibold text-white outline-none transition focus:border-amber-300 focus:ring-2 focus:ring-amber-300/20"
                  />
                </div>
              ))}
            </div>
          </section>

          <button
            type="submit"
            className="w-full rounded-lg bg-amber-300 px-5 py-3.5 text-sm font-bold uppercase tracking-[0.2em] text-slate-950 transition hover:bg-amber-200 focus:outline-none focus:ring-2 focus:ring-amber-300 focus:ring-offset-2 focus:ring-offset-slate-900"
          >
            Begin Journey
          </button>
        </form>
      </div>
    </main>
  );
}
