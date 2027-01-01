# Elysia API with Zod v4 via Standard Schema, OpenAPI, and Eden Treaty

Status: accepted (Eden Treaty is no longer used, see the amendment)

We use **Elysia** on Bun as our HTTP framework under the `/api/v1` base path with **Zod v4** (via Standard Schema) as the single schema library across the entire repository, paired with official plugins `@elysiajs/openapi`, `@elysiajs/eden`, `@elysiajs/static`, and `@elysiajs/cors`. Endpoints address repositories directly by `:owner/:repo` (URL-first, no separate registration step), return a uniform `{ data, meta: { requestId } }` success envelope, and emit **RFC 9457** (`application/problem+json`) error responses.

## Considered Options

- **Elysia + Zod v4 + `/api/v1` URL-first REST (chosen):** Elysia 1.4+ natively supports Standard Schema, allowing one schema DSL across backend routes, `@elysiajs/openapi` specs, TanStack Router search params, startup env validation, and Vercel `ai` SDK structured outputs. Addressing repos by `:owner/:repo` avoids a mandatory `POST /repositories` UUID round-trip.
- **Elysia + TypeBox (`t`):** Elysia's built-in default, but forces maintaining two schema languages alongside Zod in the frontend router and AI SDK.
- **Hono + Zod:** Portable across non-Bun runtimes, but lacks Elysia's native Eden Treaty + OpenAPI + Bun-first ergonomics.

## Consequences

- Every route validates input/output with Zod v4 and publishes live API documentation at `/openapi` and `/openapi/json`.
- The frontend consumes the API through `@elysiajs/eden` (Eden Treaty) rather than a hand-written `fetch` client.
- Every successful JSON response wraps its payload in `{ data, meta: { requestId } }`.
- Every non-2xx response returns `application/problem+json` (`type`, `title`, `status`, `detail`, `instance`, `requestId`) and never leaks raw 5xx stack traces or upstream GitHub response bodies.

## Amendment (2027-01-01)

The frontend does not use Eden Treaty, and `@elysiajs/eden` is removed. Our route registrars are generic, so the client type it infers is not usable. The frontend has a small `fetch` client (`src/modules/api`), and another one for live progress (`src/modules/progress-stream`). The JSON response types are in `src/api/contracts.ts`, and `src/api/contracts.check.ts` fails the type check when they differ from the server's Zod schemas.
