# Single-package folder modular monolith

Status: accepted (Eden Treaty is no longer used, see the amendment)

We structure `gitg` as a single-package folder modular monolith (`shared/`, `server/engines/`, `server/modules/*`, `server/index.ts`, `server/worker.ts`, `src/`) instead of a multi-package Bun workspace monorepo.

## Directory layout

```text
gitg/
├── server/
│   ├── config/          # Zod v4 environment parsing (parseEnv)
│   ├── db/              # pg Pool, Drizzle client, migrations, health probe
│   ├── lib/             # logger + HTTP envelope/problem/tracing helpers
│   ├── middleware/      # rate limiting and other request middleware
│   ├── plugins/         # Elysia plugins (tracing, errors, security headers)
│   ├── modules/*/       # feature slices, each with a public index.ts
│   ├── engines/         # pure parser/graph logic (no Elysia/Drizzle/React/AI)
│   ├── test-helpers/    # shared test DB URL + logger capture helpers
│   ├── app.ts           # createApp(deps) HTTP composition
│   ├── bootstrap.ts     # fail-fast startup + graceful shutdown
│   └── index.ts         # API runtime entrypoint
├── shared/              # cross-runtime types
└── src/                 # frontend
```

`server/config/`, `server/db/`, `server/lib/`, `server/middleware/`, `server/plugins/`, and `server/test-helpers/` are support folders shared by features; they are not feature slices and do not need their own `index.ts` unless re-exporting a public API.

## Considered Options

- **Single-package folder modular monolith (chosen):** One `package.json`, `tsconfig.json`, and `biome.json`; strict architectural boundaries enforced via `server/engines/` (pure logic with zero Elysia, Drizzle, React, or AI SDK imports) and explicit `index.ts` entrypoints per `server/modules/*` slice. API (`server/index.ts`) and background worker (`server/worker.ts`) remain separate runtime entrypoints.
- **14-package Bun workspace monorepo:** Hard `package.json` dependency enforcement, but heavy workspace boilerplate, slower refactoring, and extra TypeScript project-reference friction for a single product.

## Consequences

- Eden Treaty (`import type { App } from '@server/app'`) and `@shared/*` imports work directly with zero workspace build steps.
- API and worker can run in-process during local development and as separate containers from the same Docker image in production.
- Module boundary discipline must be upheld in code review and lint rules; extracting a package later remains straightforward if a separate deployable ever requires it.

## Amendment (2027-01-01)

The frontend does not use Eden Treaty; see the amendment of [ADR 0002](./0002-elysia-zod-openapi.md).
