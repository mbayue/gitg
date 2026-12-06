# Coding standards

Judgement calls for `/code-review`. Biome and `tsc --strict` already enforce the
mechanical rules (formatting, `any`/`@ts-ignore` bans, `noConsole`, import order),
so they are intentionally not repeated here.

## API routes

- Every `/api/v1` route declares Zod v4 `body`/`query`/`params`/`response`
  schemas and documents its non-2xx `application/problem+json` responses in
  OpenAPI so the spec matches the wire.
- Problem Details use the RFC 9457 `problemDetailsSchema`. Keep `about:blank`
  titles equal to the standard HTTP status phrase; use a custom `type` URI when
  a custom `title` is needed.

## Database and lifecycle

- Every `pg.Pool` attaches an `error` listener before it is exposed; an idle
  client disconnect or backend termination (`57P01`) must never crash the
  process.
- Async shutdown and signal handlers unregister their listeners on every exit
  path (direct `shutdown()` included), and catch/log errors instead of a bare
  `void fn()` that drops rejections.

## Tests and shared helpers

- Shared test database and logger helpers live in
  `server/test-helpers/index.ts`. Never hardcode DB ports per test file and
  never fall back tests to `DATABASE_URL`; use `TEST_DATABASE_URL` or the
  `gitg_test` default.
- Local Docker and test DB setup is documented in `README.md` and
  `.env.example`.

## Module boundaries

- Feature modules (`server/modules/*`) and `server/db` are imported only through
  their `index.ts` public API. `server/engines/**` stays free of Elysia,
  Drizzle, `pg`, React, and AI SDK imports (see `biome.json` and ADR-0001).
