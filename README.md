<div align="center">
  <img src="./public/favicon.svg" alt="gitg logo" width="64" height="64" />
  <h1>gitg</h1>
  <p><strong>Graph-first repository intelligence for GitHub.</strong></p>
  <p>
    <a href="https://gitg.xyz">gitg.xyz</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#workspace--ask">Workspace &amp; Ask</a> ·
    <a href="#architecture--stack">Architecture</a> ·
    <a href="#scripts--verification">Verification</a>
  </p>
</div>

![gitg: see your repository in bloom](./public/og-image.png)

`gitg` is a Bun-native repository intelligence platform built to surpass `gitSdm` v3 (historical notes under `docs/reference/` are archived v3 inputs, not the active specification). It ingests GitHub archives safely, extracts multi-language import graphs and file metrics deterministically, persists snapshots in PostgreSQL, and draws them as Bloom, a flower with one petal for each file, alongside fact-grounded Q&A.

## Key Capabilities

- **Safe, deterministic ingestion & AST parsing:** Fetches GitHub tarballs through `@octokit/rest` (plus an offline `mock/gitg` fixture) inside hard untrusted-input bounds — 100 MB max archive, 10,000 max indexed files (`truncated: true` when exceeded), 500 KB max parsed single file, strict zip-slip/path-traversal rejection, 120s compute timeout, and zero execution of repository scripts or hooks. Parses imports, exports, and complexity across JS/TS/JSX/TSX, Python, Go, Rust, and Java with `web-tree-sitter`, alongside `package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `requirements.txt`, `pom.xml`, and `Dockerfile` manifests.
- **Bloom:** Draws a repository as a flower, or as a garden with one flower for each folder, package or community when it is large, on a 2D canvas ([ADR 0013](./docs/adr/0013-canvas-flowers-for-the-graph.md)). Petals take the colour of their flower, their file type, their complexity or how many commits changed them in 90 days, and one type can be lit up alone. The code opens beside the flower, with what imports a file, what it imports, and its **Blast radius** in steps, including the routes between two files. Everything a petal does is also a list, a button or a search away.
- **Shareable URLs & crawler-ready metadata:** Canonical repository routes (`/:owner/:repo`, `/:owner/:repo/graph`, `/:owner/:repo/commit/:sha`, `/:owner/:repo/pull/:number`, legacy `/analyses/:id`) keep filters, selection, scope, colours, planting, trace, and the commit it is compared with in URL search params. Cached public repositories receive server-injected Open Graph / Twitter / canonical tags in HTML responses and appear in dynamic `/sitemap.xml`.
- **Fact-grounded Ask (`Ask gitg`):** Streams OpenUI compositions (`FocusGraph` stage directions, tables, counts) backed by deterministic stored facts — the model chooses layout and focus targets, never numbers, file names, or paths. Starters, table-row drills, and the actions of an answer execute locally with zero model calls.
- **Private repository isolation:** Private repositories and tokens are scoped by `HMAC(token)`, encrypted in job payloads (`TOKEN_ENCRYPTION_KEY`), expired after 1 hour, kept out of `/api/v1/repositories` listings and `/sitemap.xml`, and never sent to Ask or browser storage.

## Workspace & Ask

Opening a completed analysis shows four views. What is open, lit up or coloured in the garden, the files and the summary is kept in the address:

- **Garden:** Find a file or folder (`/` shortcut), go inside a flower, open a file, see what a change to it reaches, and choose what flowers and colours stand for. Open it at another branch, tag or commit, or compare two: new, edited and moved petals light up, and removed files lie below the flower. A pull request opens by its address: change `github.com` to `gitg.xyz`, or paste its link on the home page. An open file has its new lines marked and its old lines above them, and the blast radius can start from everything that changed. Coloured by commits, the petals show what changes often, a list names the complex files among them, and the latest commits are beside an open file.
- **Files:** The file tree with a filter, beside the flowers.
- **Summary:** Repository facts, packages, key files, communities, the longest import chain and parser diagnostics.
- **Ask gitg:** Available on public repositories (hidden automatically whenever a GitHub token is active). Free-form questions send only the question, the answer it follows up on (its question and program, never a name gitg read from the repository) and a compact non-identifying repository digest (ecosystems, dependency kinds, diagnostic codes — never file paths, symbol names, raw messages, counts, or tokens) to OpenUI Gateway (`THESYS_API_KEY`). Answers are cached for 24 hours behind per-IP quotas and a process-level daily cap.

The 60-second `colinhacks/zod` walkthrough in [docs/design/m6/demo.md](./docs/design/m6/demo.md) was made with the graph from before Bloom, which is gone.

## Quick Start

### Prerequisites

- **Bun** `1.4.x`
- **Git**, which the server uses to count commits
- **Docker** (Docker Desktop or Rancher Desktop with `docker compose`)

### Local setup

1. Copy `.env.example` to `.env` and start PostgreSQL (`pgvector/pgvector:pg17` creating both `gitg` and `gitg_test`):

   ```sh
   cp .env.example .env          # edit ports or optional keys if needed
   docker compose up -d --wait   # binds 127.0.0.1:${POSTGRES_PORT:-5432}
   bun install
   bun run db:migrate
   ```

2. Start both the API (`:3000`) and Vite frontend (`:5173`, proxying `/api` and `/openapi`) with one command:

   ```sh
   bun run dev:all
   ```

`dev:all` runs as a cross-platform Bun supervisor rather than shell backgrounding (`&`), so `Ctrl+C` stops both processes cleanly on Windows PowerShell and POSIX shells alike.

> [!TIP]
> **Custom Postgres port (`5433`) on Windows / shared Docker hosts:**
> If port `5432` is already in use, start Postgres with `POSTGRES_PORT=5433 docker compose up -d --wait` and point **both** `DATABASE_URL` and `TEST_DATABASE_URL` at `5433` in `.env` (or in PowerShell):
> ```powershell
> $env:POSTGRES_PORT = '5433'
> $env:DATABASE_URL = 'postgresql://gitg:gitg@localhost:5433/gitg'
> $env:TEST_DATABASE_URL = 'postgresql://gitg:gitg@localhost:5433/gitg_test'
> ```
> Never run `docker compose` from a temporary git worktree (it binds that worktree's `init.sql`); run it from the main checkout. See [docs/agents/workflow.md](./docs/agents/workflow.md#local-environment-gotchas) for Rancher Desktop notes.

## Running API & Worker Separately

By default (`WORKER_MODE=inline`), the API process embeds the `pg-boss` analysis job consumer so local development requires only a single server process. In production or multi-process setups, split the HTTP API and compute worker cleanly over PostgreSQL (`pg-boss` queues + `analysis_events` notifications):

```sh
# Terminal 1 — HTTP API (serves API, OpenAPI, sitemap, static bundle, and SSE streams)
WORKER_MODE=off bun start

# Terminal 2 — Background analysis worker (job consumer, compute thread, hourly cleanup)
bun run worker
```

> [!IMPORTANT]
> **Production secrets required:** Both the API and worker processes must share identical `TOKEN_HMAC_SECRET` and `TOKEN_ENCRYPTION_KEY` values (at least 32 characters each) whenever `NODE_ENV=production` or `WORKER_MODE=off`, and when starting the standalone worker. Startup fails immediately with the missing variable name if either is unset.

## Environment Variables

| Variable | Default / Required | Purpose |
| --- | --- | --- |
| `POSTGRES_PORT` | `5432` | Host port mapped by `docker-compose.yml` on `127.0.0.1` |
| `DATABASE_URL` | Required | Primary PostgreSQL (`pgvector` + `pg-boss`) connection string |
| `TEST_DATABASE_URL` | Required for tests | Isolated integration & Playwright test database (`gitg_test`) |
| `PORT` | `3000` | HTTP port for `bun run dev` / `bun start` |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated origin allowlist |
| `TRUST_PROXY` | `false` | Trust `cf-connecting-ip` / `x-real-ip` / `x-forwarded-for` behind a sanitized reverse proxy |
| `WORKER_MODE` | `inline` | `inline` (single process) or `off` (external `bun run worker`) |
| `GITHUB_TOKEN` | Optional | Server fallback GitHub PAT for higher public API rate limits |
| `THESYS_API_KEY` | Optional | Server-only OpenUI Gateway key for `Ask gitg` (`503` if unset) |
| `TOKEN_HMAC_SECRET` | Prod / split worker (`≥32` chars) | HMAC key isolating private repository snapshots |
| `TOKEN_ENCRYPTION_KEY` | Prod / split worker (`≥32` chars) | AES-256-GCM key encrypting private tokens on queued jobs |

See [.env.example](./.env.example) for rate-limit, queue-cap, SSE stream, and log-level options.

## Architecture & Stack

`gitg` is organized as a single-package **folder modular monolith** ([ADR-0001](./docs/adr/0001-folder-modular-monolith.md)) with mechanical boundary enforcement via `bun run lint:boundaries` and [Biome](./biome.json):

```text
gitg/
├── server/
│   ├── app.ts                    # Elysia HTTP composition root (/api/v1, OpenAPI, sitemap, static, SPA fallback)
│   ├── bootstrap.ts              # Server lifecycle & graceful shutdown
│   ├── worker.ts                 # Standalone pg-boss compute worker entrypoint
│   ├── engines/
│   │   ├── parser/               # Pure zero-I/O web-tree-sitter & manifest parsers (no Elysia/Drizzle/AI/React)
│   │   └── graph/                # Pure graphology builder (Louvain communities, coupling, caps)
│   └── modules/                  # Deep modules (import via root index.ts only)
│       ├── analyses/             # Job orchestration, SSE progress, cached graphs, public SEO queries
│       ├── ask/                  # Quota/cached OpenUI Gateway Ask service & digest builder
│       ├── history/              # Commits per file in 90 days, counted with Git and never analyzed
│       ├── health/               # /api/v1/health PostgreSQL + pgvector probe
│       └── repositories/         # Octokit ingestion, mock/gitg fixture, tarball caps, file tree
├── src/
│   ├── app/                      # TanStack Router routes, the frame of every screen, dynamic document SEO hook
│   └── modules/                  # Feature modules (Bloom, graph data, answer UI, summary, recent, API)
├── public/                       # Favicons, PWA icons, site.webmanifest, og-image.png, robots.txt
├── e2e/                          # Offline Playwright E2E suite (server + mock/gitg against gitg_test)
└── docs/                         # ADRs (0001–0013), research notes, roadmap, agent workflow, design audits
```

- **Backend:** Bun `1.4.x` · Elysia · Zod v4 · `@elysiajs/openapi` · `@elysiajs/cors` · `@elysiajs/static` · PostgreSQL + `pgvector` · Drizzle ORM · `pg-boss` · `@octokit/rest` · `web-tree-sitter` · `graphology` · Vercel `ai` SDK · `pino` · Biome
- **Frontend:** React 19 · Vite · TanStack Router · TanStack Query · Tailwind CSS 4 · Base UI · Zustand · Canvas 2D (Bloom) · CodeMirror 6 · `@openuidev/react-lang`

## Scripts & Verification

### Common commands

| Command | Description |
| --- | --- |
| `bun run dev:all` | Run API (`:3000`) and Vite (`:5173`) together |
| `bun run dev` / `bun run dev:web` | Run API or Vite dev server individually |
| `bun run build` | Build production SPA bundle into `dist/` |
| `bun start` | Serve built `dist/` and API from one origin |
| `bun run worker` | Run standalone background compute worker |
| `bun run db:migrate` | Apply Drizzle migrations to `DATABASE_URL` |
| `bun run check` | Fast non-browser gate (lint, boundaries, patterns, typecheck, `bun test`) |
| `bun run test` | Run pure unit & API/Postgres integration tests |
| `bun run test:e2e` | Build `dist/` and run Playwright E2E suite |

### Non-browser gate (`bun run check`)

- **Included:** Biome (`lint`), dependency boundaries (`lint:boundaries` via `dependency-cruiser`), repo-specific checks (`lint:patterns`), TypeScript strict checks across server and frontend (`typecheck`), and unit + integration suites (`bun test`).
- **Not included:** Production Vite `build`, Playwright E2E (`test:e2e`), starting the server, or running standalone `db:migrate`. Database-backed tests require a reachable `gitg-postgres` `gitg_test` instance.

### Browser E2E suite (`Playwright`)

`bun run test:e2e` builds `dist/`, boots `e2e/server.ts` on `:4173` against `gitg_test` using the deterministic `mock/gitg` fixture (zero network calls), and runs Playwright across `desktop` (`1440×900`) and `mobile` (`390×844`) viewports, with the journeys through Bloom again in the dark theme (`desktop-dark`, `mobile-dark`):

```sh
bunx playwright install chromium   # once per machine
bun run test:e2e
```

> [!NOTE]
> Agents run every test on Sandcovery, including single specs, because the Playwright suite can saturate laptop CPUs. See [docs/agents/workflow.md](./docs/agents/workflow.md#local-environment-gotchas) for the commands.

## Deployment

A multi-stage non-root [Dockerfile](./Dockerfile) and production Docker Compose stack (`pgvector` + one-shot `migrate` + `api` + optional `split-worker`) live in [deploy/docker-compose.yml](./deploy/docker-compose.yml). See [deploy/README.md](./deploy/README.md) for deployment setup (works on any Docker host, Dokploy/Coolify, or a VM behind Caddy/Nginx/Traefik), required environment variables, and reverse-proxy settings.

## Documentation & Standards

- [AGENTS.md](./AGENTS.md) — Engineering rules, official-SDK policy, untrusted input caps, and test seams
- [CODING_STANDARDS.md](./CODING_STANDARDS.md) — Judgement-call coding and E2E standards
- [GLOSSARY.md](./GLOSSARY.md) — Canonical domain vocabulary
- [docs/roadmap.md](./docs/roadmap.md) — 10-milestone roadmap (`M1–M10`)
- [docs/design/bloom.md](./docs/design/bloom.md) — How gitg looks and speaks: colours, type, layout, parts, and wording
- [docs/adr/](./docs/adr/) — Architecture Decision Records (`0001`–`0013`)
- [server/modules/README.md](./server/modules/README.md) — Deep-module layout and boundary rules
- [docs/agents/](./docs/agents/) — Milestone workflow, issue tracker, triage labels, and domain-doc conventions
