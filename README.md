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
- **Frontend:** React 19 · Vite · TanStack Router · TanStack Query · Tailwind CSS 4 · shadcn/ui (Base UI) · `react-resizable-panels` · `@tanstack/react-virtual` · isolated Zustand stores · `graphology` · Sigma.js v3 · `d3-hierarchy` · CodeMirror 6

## Next Step

Run `/to-spec` for **M1** (Project Scaffold, Database & API Shell), then `/to-tickets` to slice M1 into vertical GitHub sub-issues.
