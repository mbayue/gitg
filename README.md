# gitg

Graph-first repository intelligence platform for GitHub.

- **Domain:** https://gitg.xyz
- **Status:** Architecture locked; ready for **M1** spec and implementation.

This is a from-scratch Bun-native rewrite designed to surpass `gitSdm` v3 (kept untouched in a separate reference repo). Notes under `docs/reference/` are historical v3 inputs, not the current spec.

## Architecture & Docs

- [AGENTS.md](./AGENTS.md) — Engineering rules, official-SDK policy, stack summary, and test seams
- [GLOSSARY.md](./GLOSSARY.md) — Canonical domain vocabulary
- [docs/roadmap.md](./docs/roadmap.md) — Stretched 10-milestone roadmap (**M1–M4** backend first, **M5–M6** from-scratch frontend, **M7–M9** full parity & AI/search upgrades, **M10** hardening & launch)
- [docs/adr/](./docs/adr/) — Architecture Decision Records (`0001`–`0006`)
- [docs/agents/](./docs/agents/) — Issue tracker (`mbayue/gitg` GitHub Issues), triage labels, and domain-doc rules

## Stack at a Glance

- **Backend:** Bun 1.4.x · Elysia · Zod v4 · `@elysiajs/openapi` · `@elysiajs/eden` · PostgreSQL + `pgvector` · Drizzle ORM · `pg-boss` · `@octokit/rest` · `web-tree-sitter` · Vercel `ai` SDK · Biome · `pino`
- **Frontend:** React 19 · Vite · TanStack Router · TanStack Query · Tailwind CSS 4 · shadcn/ui (Base UI) · Motion · `react-resizable-panels` · `@tanstack/react-virtual` · isolated Zustand stores · `graphology` · Sigma.js v3 · `d3-hierarchy` · CodeMirror 6

## Local Database

```sh
cp .env.example .env          # then edit DATABASE_URL / TEST_DATABASE_URL if needed
docker compose up -d --wait   # pgvector/pgvector:pg17 on 127.0.0.1:5432
bun run db:migrate            # apply versioned Drizzle migrations
```

`db:migrate` reads `DATABASE_URL` from `.env`, so create `.env` from `.env.example`
before the first migration. Compose creates both `gitg` (development) and `gitg_test`
(integration tests) databases.

If host port `5432` is taken, run `POSTGRES_PORT=5433 docker compose up -d --wait` and
update the port in **both** `DATABASE_URL` and `TEST_DATABASE_URL` in `.env` to match
(for example `postgres://gitg:gitg@localhost:5433/gitg` and
`postgres://gitg:gitg@localhost:5433/gitg_test`). Compose binds the host port to
`127.0.0.1` only.

## Running the API and the worker

By default (`WORKER_MODE=inline`) the API process also runs the analysis job
consumer, so `bun run dev` is all you need locally. Production can run the
consumer as its own process:

```sh
# Terminal 1 — API without an inline consumer
WORKER_MODE=off bun start

# Terminal 2 — analysis worker: consumer, compute thread, hourly cleanup
bun run worker
```

The two processes share only PostgreSQL: jobs live in `pg-boss` and progress
events in `analysis_events`, so SSE clients connected to the API still receive
updates produced by the worker.

Both processes need the same `TOKEN_HMAC_SECRET` and `TOKEN_ENCRYPTION_KEY`
(each at least 32 characters). They are required whenever `NODE_ENV=production`
or `WORKER_MODE=off`, and by the worker; only inline development may omit them
and generate per-boot random values. Startup fails with the variable name (not
its value) when a required secret is missing.

## Ask gitg

Ask turns a question about a completed public analysis into a small interface
composed from fixed `Answer components` (`Stat`, tables, a breakdown chart,
diagnostic groups). The model chooses components and tells each one what to
show; every count, name and path is read by the component from the stored
analysis, never written by the model (ADR 0009). Answers stream in and each
question is independent.

- **Setup:** set `THESYS_API_KEY` (a server-only `sk-th-...` secret) in `.env`.
  Ask uses OpenUI Gateway at `https://api.thesys.dev/v1`. With the key blank the
  rest of the summary works and the Ask route answers `503`.
- **Scope:** public analyses only. Ask is hidden while a GitHub token is in use,
  and the server never forwards a token to the model.
- **Cost control:** identical questions come from a bounded in-process cache,
  a per-IP quota, and a global daily cap below the free tier. A cached starter
  question still answers after a quota is spent.
- **No real provider in tests:** unit and browser tests inject a fake model
  (`ai/test`); the real Gateway model is built only in `server/bootstrap.ts`.

The browser library and the committed server spec must stay in sync:

```sh
bun scripts/generate-answer-spec.ts   # rewrites shared/answer-library.spec.ts
```

`bun run check` fails when the committed spec is stale. The five-question demo
for the buildathon video, with the exact starter taps and the one typed
question, is written down in [`docs/design/m5.5/demo.md`](docs/design/m5.5/demo.md).
It uses only a completed public analysis, so no token is ever involved.

To verify one real call in your own shell, with the API running and
`THESYS_API_KEY` set in `.env`, open a completed public analysis and run:

```sh
GITG_BASE_URL=http://localhost:3000 \
  bun scripts/smoke-ask.ts <analysisId> "How many files were indexed?"
```

`scripts/smoke-ask.ts` never reads the key, and a real Gateway call is never
part of `bun run check` or `bun run test:e2e`; the manual result is recorded in
the demo doc.

## Running and testing the frontend

The app is a single-page React build served by the same server as the API. In
development Vite proxies `/api` and `/openapi` to the API on the same origin, so
there are no cross-origin calls.

Prerequisites for the API, migration and database-backed test commands below: the
`gitg-postgres` container must be running and reachable on the port in
`DATABASE_URL` (`5432` by default, `5433` in some local setups), and `.env` must exist with both database URLs pointing at it:

```sh
docker compose up -d --wait
bun run db:migrate             # apply versioned migrations once
```

On Windows PowerShell, set the port in both URLs as environment variables, for
example `$env:DATABASE_URL='postgresql://gitg:gitg@localhost:5433/gitg'` and
`$env:TEST_DATABASE_URL='postgresql://gitg:gitg@localhost:5433/gitg_test'`.

```sh
bun run dev:all    # API on :3000 plus Vite on :5173, one terminal, Ctrl+C stops both
bun run dev        # API only (inline analysis consumer)
bun run dev:web    # Vite only, proxying /api to :3000
bun run build      # production bundle into dist/
bun start          # API + built app on one origin; deep links fall back to the app
```

`dev:all` is a small Bun script, not a shell `&`, so it works the same in
PowerShell and POSIX shells.

Pure frontend modules (repository parsing, event-stream framing, credential
store, problem mapping, motion and sky math) run with the server suite:

```sh
bun test
```

The browser suite builds `dist/`, boots `e2e/server.ts` on `:4173` against
`gitg_test` and the offline `mock/gitg` adapter, and runs Playwright in the
`desktop` (1440x900) and `mobile` (390x844) projects:

```sh
bunx playwright install chromium   # once per machine
bun run test:e2e
```

`bun run check` is the fast, non-browser gate:

- included: Biome (`lint`), dependency boundaries for the server and
  `src/modules` (`lint:boundaries`), repository-specific pattern checks
  (`lint:patterns`), both TypeScript projects (`typecheck`), and the unit and
  database integration tests (`bun test`).
- not included: Playwright (`test:e2e`), the production `build`, starting the
  API, or the standalone `db:migrate` command. The unit and integration tests still need the
  Docker `gitg_test` database; they are not fully offline.

Visual acceptance screenshots of the entry, progress, summary, failed and
private-token states are written by `e2e/visual-acceptance.e2e.ts` to
`m5-final-shots` under `$TEMP` when it is set, otherwise under the system temp
directory (never into the repository).

