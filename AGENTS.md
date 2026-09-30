<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Narrative Module

- Narrative server wiring lives under `src/lib/narrative/`; provider, persistence, environment, and composition-root modules are server-only.
- Route handlers authenticate the user, validate input with shared Zod schemas, verify session ownership, and delegate turn processing to the session-scoped `NarrativeDirector`.
- Keep model output untrusted: validate schemas, enforce `StatRuleSet`, and commit state with the optimistic ledger version. Never hold a ledger mutex across database or LLM I/O.
- Narrative environment variables are documented in `.env.example` and validated together by `src/lib/narrative/env.ts`.
- Persistence changes require a Prisma migration and regenerated client. SQLite stores array-shaped columns as JSON and maps them at the repository boundary.
- Gemini configuration enables semantic embeddings via `createGeminiEmbedder`; BM25 lexical retrieval always runs alongside it and both are fused with reciprocal rank fusion.
- Run `npm.cmd test`, `npx.cmd tsc --noEmit`, and `npm.cmd run lint` after narrative changes.
