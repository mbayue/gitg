# Single-package folder modular monolith

Status: accepted

We structure `gitg` as a single-package folder modular monolith (`shared/`, `server/engines/`, `server/modules/*`, `server/index.ts`, `server/worker.ts`, `src/`) instead of a multi-package Bun workspace monorepo.

## Considered Options

- **Single-package folder modular monolith (chosen):** One `package.json`, `tsconfig.json`, and `biome.json`; strict architectural boundaries enforced via `server/engines/` (pure logic with zero Elysia, Drizzle, React, or AI SDK imports) and explicit `index.ts` entrypoints per `server/modules/*` slice. API (`server/index.ts`) and background worker (`server/worker.ts`) remain separate runtime entrypoints.
- **14-package Bun workspace monorepo:** Hard `package.json` dependency enforcement, but heavy workspace boilerplate, slower refactoring, and extra TypeScript project-reference friction for a single product.

## Consequences

- Eden Treaty (`import type { App } from '@server/app'`) and `@shared/*` imports work directly with zero workspace build steps.
- API and worker can run in-process during local development and as separate containers from the same Docker image in production.
- Module boundary discipline must be upheld in code review and lint rules; extracting a package later remains straightforward if a separate deployable ever requires it.
