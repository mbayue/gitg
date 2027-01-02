# Implementation Roadmap

`gitg` is delivered in **10 small, independently verifiable milestones** — backend foundation first (**M1–M4**), from-scratch frontend (**M5–M6**), full `gitSdm` parity & intelligence upgrades (**M7–M9**), and production hardening (**M10**). Dependency health is one more milestone, which has no number yet.

Each milestone becomes one canonical **GitHub Spec issue** (`/to-spec`) sliced into vertical sub-issues with `blocked_by` dependencies (`/to-tickets`).

---

## Phase 1 — Backend Foundation & Core Engine

### M1 — Project Scaffold, Database & API Shell
- Bun 1.4.x, TypeScript strict, Biome, Docker Compose (`pgvector/pgvector` + dedicated `gitg_test` database), Drizzle ORM, Zod v4 startup env validation, `pino` structured JSON logs.
- Elysia `/api/v1` app with `@elysiajs/openapi` (`/openapi`, `/openapi/json`), `@elysiajs/cors`, `@elysiajs/static`, `{ data, meta: { requestId } }` success envelope, RFC 9457 (`application/problem+json`) error handler, request-context & rate-limit middleware, and `GET /api/v1/health`.
- CI workflow (lint, typecheck, test).
- **Done when:** `bun dev` serves `/openapi` and `GET /api/v1/health` passes against Docker Postgres; CI is green.

### M2 — GitHub Ingestion & Untrusted Tarball Boundary
- `@octokit/rest` (+ retry & throttling plugins) behind injectable `GitHubClient` + offline `mock/gitg` fixture.
- `downloadTarballArchive` snapshot ingestion enforcing all safety caps: max tarball 100 MB, max 10,000 files (`truncated: true`, prioritizing manifests & source files), max 500 KB single file, strict zip-slip/path-traversal rejection, zero script/hook execution.
- File tree builder, file classifier, and `GET /api/v1/repositories/:owner/:repo/files` (`?path=&ref=`).
- **Done when:** Offline `bun:test` covers injected `fetch`, synthetic tarballs, zip-slip, oversize, and 404/403/429 error mapping; real public repos ingest cleanly.

### M3 — Deterministic Parser Engine (`server/engines/parser`)
- Pure, zero-I/O parser adapter layer (no Elysia, Drizzle, React, or AI SDK imports).
- `web-tree-sitter` import/export extraction for JS/TS/JSX/TSX (ADR-0007) + `tsconfig.json` path-alias resolution.
- Manifest & monorepo workspace parsers (`JSON.parse` for `package.json`, `Bun.TOML.parse` for `Cargo.toml`/`pyproject.toml`, plus `go.mod`, `requirements.txt`, `pom.xml`, `Dockerfile`).
- `web-tree-sitter` adapters for Python, Go, Rust, and Java; file complexity scoring (LOC, imports, exports, score).
- **Done when:** Pure `bun:test` suite verifies multi-language imports, path aliases, monorepo workspaces, malformed manifests, and empty repos.

### M4 — Graph Engine, Postgres Snapshots & Async Jobs (`pg-boss` + SSE)
- Pure `server/engines/graph` powered by `graphology` (`repo`, `package`, `folder`, `file` nodes; `contains`, `imports`, `depends_on` edges; degree, Louvain communities, blast radius, deterministic node caps).
- Drizzle tables (`repositories`, `repository_refs`, `analysis_runs`, `analysis_jobs`, `graph_snapshots`, `file_metrics`) + `HMAC(token)` private-repo isolation.
- `pg-boss` durable job worker (`server/worker.ts`, runnable in-process in dev or as a separate container in prod) with `singletonKey` idempotency, retry + exponential backoff, 120s timeout/lease, cancellation, and Postgres-coordinated SSE stream (`/api/v1/analyses/:id/events`).
- Endpoints: `GET /api/v1/repositories`, `GET /api/v1/repositories/:owner/:repo`, `POST /api/v1/repositories/:owner/:repo/analyze`, `GET /api/v1/analyses/:id`, `GET /api/v1/analyses/:id/events`, `POST /api/v1/analyses/:id/cancel`, `GET /api/v1/repositories/:owner/:repo/graph`.
- **Done when:** Integration tests (`app.handle` + `gitg_test`) verify SHA cache hits, SSE progress stages, cancellation, private-repo isolation, and real-repo analysis on `mock/gitg`, a medium TS repo, and a large repo (3k–8k files).

---

## Phase 2 — From-Scratch Frontend & Flagship Explorer

### M5 — Frontend Foundation, Design System & Repo Entry
- Designed **from scratch** using `gemini-frontend-design` and audited with `web-design-guidelines` (never copying `gitSdm` v3 screens).
- React 19 + Vite + TanStack Router (type-safe URL search params) + TanStack Query + a typed `fetch` client + Tailwind CSS 4 + Base UI + isolated Zustand stores + light/dark themes.
- Repo input / entry screen, recently analyzed repos, live SSE analysis progress view, and clean loading/empty/error states.
- **Done when:** Type-safe SPA connects end-to-end to `/api/v1` and passes visual verification on desktop and `390x844` mobile.

### M6 — Architecture Explorer (WebGL) & CodeMirror 6 Inspector
- Renderer adapter backed by `graphology` + Sigma.js v3 (WebGL) + `d3-hierarchy` (Organic Cluster and Hierarchy Network layouts). Since replaced by Bloom ([ADR 0013](./adr/0013-canvas-flowers-for-the-graph.md)).
- Node selection, double-click expand, neighborhood focus, subgraph isolation, type/extension/folder filters, search-and-jump, and strict Reset & Fit View contracts.
- Virtualized file tree (`@tanstack/react-virtual`) + CodeMirror 6 read-only inspector with line numbers, `Ctrl+F`, folding, and exact `?file=&line=` jump-to-line highlighting.
- Offline Playwright E2E suite against `mock/gitg`.
- **Done when:** First complete usable `gitg` release renders large repos at 60 FPS with working jump-to-line inspection and green E2E tests.

---

## Phase 3 — Full Parity & Intelligence Upgrades

### M7 — Git History, Revision Compare & Overlays
- Branches, tags and commits (`GET .../revisions` in `server/modules/repositories/`, #109).
- What is different between two commits (`GET .../changes` in `server/modules/repositories/`, #110): new, edited and moved petals light up, removed files lie below the flower.
- Reading a changed file (#111): new lines are marked and old lines are above them, a removed file opens as it last was, and the blast radius can start from everything that changed.
- A pull request opens by its address (`GET .../pulls/:number` in `server/modules/repositories/`, #112), from a fork too, compared from where it left its base branch.
- What changes often (`GET .../history` in `server/modules/history/`, #113): petals coloured by commits in 90 days, the complex files that change often, and the latest commits beside an open file. Git downloads commits and folder lists without file contents into a folder that is deleted after counting.
- Not built yet: a timeline of the commits.
- Nobody is ranked, so there are no contributor charts. Dependency health is a milestone of its own, below.

### M8 — Persistent Semantic Search (`pgvector`)
- `server/modules/search/`: line-aware code chunker, `ai` SDK `embedMany`, Drizzle + `pgvector` tables (`code_chunks`, `embeddings`) indexed via `pg-boss` (`search.indexing` SSE stage) keyed by `owner/repo@sha` (auto-refreshes when commit SHA changes).
- Endpoint `POST /api/v1/repositories/:owner/:repo/search` + frontend search UI jumping directly into CodeMirror 6 at the matched line range.

### M9 — AI Intelligence & Architecture Studio
- `server/modules/intelligence/`: Vercel `ai` SDK (`@ai-sdk/google`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`) + `MockLanguageModelV2` offline provider + BYOK key-hash isolation.
- Streaming codebase Q&A (`POST .../ask` grounded in `pgvector` chunks with verified `file:line` citations), architecture summaries, onboarding/learning paths, refactor insights, and Mermaid `Diagram` studio (`GET/POST .../diagrams`) with `@ai-sdk/react` UI and diagram export.

### Dependency Health (not built yet, no number yet)
- `GET .../metrics` and its panel. This was part of M7, but it is not Git history and needs other data, so it gets a milestone of its own.

---

## Phase 4 — Production Hardening

### M10 — Regression Suite, Observability & `gitg.xyz` Launch
- Full 12-scenario Playwright + integration regression suite (Organic Cluster & Hierarchy Reset/Fit View, layout switch preserving selection, branch diff, monorepo workspaces, malformed manifests, job cancel cleanup, worker restart recovery, persistent search after restart, grounded AI citations).
- Real-repo performance benchmarks, `@elysiajs/opentelemetry` telemetry, production multi-stage Dockerfile (`api` + `worker` entrypoints), and `gitg.xyz` launch & `gitSdm` cutover review.
