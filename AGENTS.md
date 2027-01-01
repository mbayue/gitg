# gitg

Graph-first repository intelligence platform (`https://gitg.xyz`). Built as a Bun-native, single-package folder modular monolith.

## Engineering rules

- **Official SDKs & built-ins first:** Always use official SDKs, runtime built-ins, and official framework plugins over hand-rolled helpers (`@octokit/rest`, `@elysiajs/*`, `pg-boss`, `ai` SDK, `graphology`, `web-tree-sitter`, `Bun.TOML`/`Bun.YAML`/`Bun.JSONC`/`Bun.XML`/`Bun.Glob`, Biome, RFC 9457).
- **Strict module boundaries:** `server/engines/` (`parser/`, `graph/`) must never import Elysia, Drizzle, React, or AI SDKs (enforced by `biome.json`). Feature modules (`server/modules/*`) and engines (`server/engines/*`) are deep modules enforced by `bun run lint:boundaries` — see [server/modules/README.md](./server/modules/README.md) before adding or importing one.
- **Deterministic vs AI separation:** AI enrichment (`server/modules/intelligence/`) must never overwrite deterministic `Analysis` or `Graph` facts.
- **Untrusted repository safety caps:** Max tarball 100 MB, max extracted/indexed files 10,000 (`truncated: true` if exceeded), max single parsed file 500 KB, job timeout 120s, strict zip-slip/path-traversal rejection, zero execution of repository scripts/hooks.
- **Security & privacy:** Never log tokens or secrets; never echo raw 5xx errors or upstream GitHub bodies; isolate private repositories (`repo.private === true`) by `HMAC(token)` with short TTL.
- **TypeScript & tooling:** Bun 1.4.x, TypeScript strict, Zod v4 everywhere via Standard Schema, Biome for linting/formatting (see `biome.json`), `pino` for server logs.
- **Frontend design from scratch:** Do not copy `gitSdm` v3 screens; design all `gitg` UI from scratch using the `gemini-frontend-design` skill and audit every UI slice against `web-design-guidelines` (visually verified on desktop and `390x844` mobile).
- **Explicit permission for git push & merge:** Never run `git push` or `gh pr merge` without explicit, standalone user permission right before the action (never bundle push/merge into an edit, commit, or retro approval).

## Coding standards & local setup

- **Judgement-call review rules:** [CODING_STANDARDS.md](./CODING_STANDARDS.md)
- **Run tests off the laptop.** Use the Sandcovery workflow for all gitg tests. Do not run tests on the local machine. If Sandcovery is unavailable, report the blocker before running tests anywhere else.
- **Local Docker, Rancher Desktop startup, dev preview & test DB setup:** [README.md](./README.md), [.env.example](./.env.example), and [docs/agents/workflow.md#local-environment-gotchas](./docs/agents/workflow.md#local-environment-gotchas)

## Stack at a glance

- **Backend:** Bun + Elysia + Zod v4 + `@elysiajs/openapi` + `@elysiajs/eden` + `@elysiajs/static` + PostgreSQL + `pgvector` + Drizzle ORM + `pg-boss` + `@octokit/rest` + `web-tree-sitter` + Vercel `ai` SDK.
- **Frontend:** React 19 + Vite + TanStack Router + TanStack Query + Tailwind CSS 4 + shadcn/ui (Base UI) + Motion + `react-resizable-panels` + isolated Zustand stores + `graphology` + Canvas 2D for Bloom ([ADR 0013](./docs/adr/0013-canvas-flowers-for-the-graph.md)) + Sigma.js v4 (until #97 removes it) + CodeMirror 6.
- **Roadmap:** 10-milestone backend-first plan (`M1–M10`). See `docs/roadmap.md`.

## Test seams

1. **Pure engines (`server/engines/parser`, `server/engines/graph`):** Pure `bun:test` unit tests, zero I/O.
2. **Ingestion (`server/modules/repositories`):** `bun:test` with injected `fetch` into `@octokit/rest` and synthetic in-memory tarballs (zero network).
3. **API + DB integration:** `app.handle(new Request(...))` against a `gitg_test` Postgres (`pgvector` + `pg-boss`).
4. **Graph & E2E:** Playwright offline against `mock/gitg` (Reset, Fit View, filters, layout switches, CodeMirror jump-to-line).

## Agent skills

### Milestone workflow

When starting a milestone, slicing tickets, running Orca workers, or reviewing and merging a PR, follow [docs/agents/workflow.md](./docs/agents/workflow.md).

### Issue tracker

Issues and specs are tracked in GitHub Issues (`mbayue/gitg` via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role triage vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
