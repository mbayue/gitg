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

## Running and testing the frontend

The app is a single-page React build served by the same server as the API. In
development Vite proxies `/api` and `/openapi` to the API on the same origin, so
there are no cross-origin calls:

```sh
bun run dev        # API on :3000 (inline analysis consumer)
bun run dev:web    # Vite dev server on :5173, proxying /api to :3000
bun run build      # production bundle into dist/
bun start          # API + built app on one origin; deep links fall back to the app
```

Unit tests for the pure frontend modules (repository parsing, credential store,
problem mapping) run with the rest of the suite via `bun test`. The browser suite
drives the real API against `gitg_test` with the offline `mock/gitg` adapter and
the built app:

```sh
bun run test:e2e   # builds dist/, boots e2e/server.ts, runs Playwright (desktop + 390x844)
```

`bun run check` covers Biome, module boundaries (server and `src/modules`),
pattern lint, both TypeScript projects and the unit tests. Playwright is a
separate command because it needs Docker and a browser.
