# Coding standards

Judgement calls for `/code-review`. Biome, `dependency-cruiser` (`lint:boundaries`),
and `tsc --strict` already enforce the mechanical rules (formatting,
`any`/`@ts-ignore` bans, `noConsole`, import order, module/engine/db import
boundaries, and cycle checks), so they are intentionally not repeated here.

## API routes

- Every `/api/v1` route validates inputs with Zod v4 `body`/`query`/`params`
  schemas and defines Zod v4 response schemas. Routes with non-2xx
  `application/problem+json` responses document both success and error
  contracts via `detail.responses` derived with `z.toJSONSchema(...)` (rather
  than Elysia's `response` hook, which overrides custom problem media types)
  so `/openapi/json` matches the wire.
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

## Lifecycle failure paths

Background work (job queues, worker threads, listeners, timers) fails in ways
the happy-path tests never reach. Review every new background path for these:

- **Every pending promise settles.** A promise held by a pool, queue, or
  listener has a settle path on crash, `stop()`, timeout, and abort, and a slot
  is cleared *after* its promise settles. A spawn or readiness wait has its own
  timeout.
- **Every created row reaches a terminal state.** When a row is written before
  its background job exists, every later failure (enqueue error, `null` send,
  encryption error, lost or expired job) moves it to a terminal status with a
  stable code. Preconditions are rejected before the row is created. Library
  retention never deletes work that is still waiting.
- **Ready before intake, intake stops first.** A server listens only after the
  services it hands work to have started, and fails startup if they cannot.
  Shutdown stops intake first, then workers, then the database, using
  `finally` so one failed stop cannot strand the rest.
- **A child process is bounded and never left behind.** A program that the
  server starts has a limit on its time, memory, disk use and printed output,
  and gets only the environment variables it needs. On a limit, on abort and on
  shutdown it ends together with its own helpers, as a process group
  (`server/modules/history/lib/git.ts`).
- **Test-only behaviour stays behind an explicit option.** Fixture adapters
  and failure scenarios (slow, stuck, flaky repositories) run only when a
  test sets an option that production wiring never sets, and keep their state
  on the instance rather than in module state.

## Tests and shared helpers

- Shared test database and logger helpers live in
  `server/test-helpers/index.ts`. Never hardcode DB ports per test file and
  never fall back tests to `DATABASE_URL`; use `TEST_DATABASE_URL` or the
  `gitg_test` default.
- Local Docker and test DB setup is documented in `README.md` and
  `.env.example`.
- Wall-clock guards (`expect(elapsed).toBeLessThan(...)`) leave at least 3x
  headroom over the runtime measured in the full `bun test` suite, and are set
  just tight enough to catch the complexity regression they guard.
- An e2e test that edits or seeds shared database rows removes them in a
  `finally`, so no later test or run reads its fixture.
- Every e2e assertion must be able to go red. Wait for the request or response
  that proves the behaviour, not for UI that was already on screen; let errors
  in a test body fail the test (a `.catch` belongs only in cleanup); tie each
  asserted value to its own label or row; assert a non-empty sample before an
  `every()`; match URLs on the exact pathname. A new regression test is shown
  failing against the old code before it is trusted.
- A test that asserts a policy for a class of inputs uses a fixture shaped like
  production — for example a hash-named file under `assets/` for immutable
  cache headers — so the test cannot pass while encoding the wrong case.
- A stubbed request that must stay in flight while the test asserts on it is
  released by the test (a promise the test resolves), never by a timer; a
  timer that is long enough locally expires early on a slower CI runner
  (`bun run lint:patterns` rejects the usual forms in `e2e/**/*.e2e.ts`).
- `getByRole('button', { name: ... })` locators should scope to their landmark or
  anchor with `{ exact: true }` / regex whenever something that opens can
  introduce sibling buttons.
- In a popup or menu e2e test, wait for the item to have focus before pressing
  a key inside it.

## Frontend data

- Cache revision-specific results indefinitely only when every revision in the
  key is a full commit SHA. Resolve branch names, tags and abbreviated SHAs
  again on selection. Check that selecting a moved branch shows its new tip
  while a shared link pinned to the original commit still opens that commit.
- An endless `staleTime` only protects a query that has data: one that failed
  runs again on every return to the page. When a request is costly for the
  server, also set `refetchOnWindowFocus` and `refetchOnReconnect` to `false`.
- A redirect or navigation that follows query data waits for a fresh answer,
  and keeps waiting while the query is paused offline (`isFetching` and
  `isPaused`).

- An effect that creates a long-lived renderer (the stage that draws Bloom, a
  code editor) lists only the data it renders in its deps and
  reads callback props through a ref. Callers pass inline arrows, so a
  callback in the deps tears the renderer down and rebuilds it every render.
- An engine that sizes itself from the viewport cannot trust only a
  render-time snapshot: after attaching its resize listener, reconcile against
  the current viewport so changes between render and the passive effect cannot
  leave it stale. Keep the initial read out of the effect when it would force
  a layout; reconcile from a timer or observer callback instead.
- When refactoring conditional Tailwind class strings, keep base utilities
  that apply below a variant breakpoint in every branch (`place-items-center`
  alongside `lg:place-items-stretch`); a shared base class must not disappear
  silently.
- TanStack Query sets `isError` when a background refetch fails while data is
  still cached. Before swapping a working view for an error view, check
  `data === undefined` (or use `isRefetchError` / `isFetchNextPageError`) and
  keep the cached view for a transient refetch failure. When that cached view
  hosts a live session (SSE or polling) that relies on `invalidateQueries` to
  swap views, ensure the live session still enters its stopped/retry state if a
  transient refetch failure leaves the view mounted.
- When one mounted component switches between views via URL state
  (`activeView`) while keeping TanStack Query data cached across views, effects
  that write URL search params or bind view-specific keyboard shortcuts must
  guard on `activeView`, not only on cached data.
- A control that picks a result for the user (Enter in a search field, a
  completed name) acts only when that result is certain. The choice is one pure
  function, with unit tests for a list that is loading, failed, cut off and
  complete; also check that the remote search matches capitals the way the local
  filter does.
- Derive what the picture shows and lights up from the active filter, never from
  hardcoded kind checks (`kind === 'file' || kind === 'package'`), so
  filter-default changes and URL params stay in sync.
- Test URL-backed filter parsers and serializers for default, `'all'`, array,
  and invalid inputs so every reachable UI state round-trips cleanly; key
  pagination and scroll-reset effects on collection identity or entity ID, never
  on `.length`.

## Module boundaries

- Keep root entrypoints small; split focused sibling entrypoints (like
  `github-client.ts`) instead of turning `index.ts` into a giant barrel
  re-exporting all of `lib/` (see `server/modules/README.md`).
- Do not repeat a numeric literal from a constant in a nearby comment (for
  example `240 ms` while the constant beside it says `320`); describe
  the intent or reference the constant so the comment cannot drift.

## Removing code

- A removed screen, component or module may also have been a fallback. List every
  case it handled besides its main job (a render error, a failed download, a
  browser without a feature, a lost connection) and name what handles each one
  now. Cause each failure that no test covers in a browser.
- Search `AGENTS.md`, `README.md`, this file, `docs/` and the code comments for the
  name of each removed feature, function and package. Update what describes
  today; an ADR keeps its decision and gets an amendment.

## Security, streaming, and caching

- **Proxy cache isolation on errors too:** Endpoints varying on auth/BYOK
  headers must emit `Vary` (and `Cache-Control: private, no-store` for private
  or credentialed calls) on both success responses and thrown `ApiProblemError`
  responses. Append to `Vary` through `server/lib/http/vary.ts` so the CORS
  `Origin` value survives (`bun run lint:patterns` rejects direct assignment).
- **Static/SPA route matrix:** Any change to static serving or SPA fallback
  keeps the route matrix covered in `server/static-serving.test.ts`: `/`,
  hashed `/assets/*` immutable, missing asset `404`, direct `/index.html`
  redirect, unmatched HTML `404` with `no-cache`, and unknown `/api/v1/*`
  problem details.
- **Untrusted-key dictionary lookups:** Use `Map` or guard plain-object lookups
  with `Object.hasOwn(...)` whenever indexing by untrusted strings (filenames,
  extensions, headers) so prototype properties (`constructor`, `toString`)
  never leak.
- **Consistent file limits:** When a feature lists, counts or compares files,
  use the snapshot’s eligibility rules, ranking and limit. Distinguish a file
  outside the visible set from one absent from the repository. Check both
  directions of a move across the cutoff, an unchanged file promoted into
  view, and the incomplete-result warning when either side is limited.
- **Bounded work on untrusted input:** Every loop over attacker-controlled
  content or collections (archive entries, files, imports, manifest keys,
  globs, export maps, workspace walks) has a named cap applied *while
  collecting*, and its per-item work is bounded or cached. A cap applied after
  the work is done, or a nested scan over two attacker-sized sets, is a
  finding. Attach `'error'`/`'close'` handlers to entry streams and preserve
  timeout/abort errors (`504`) separately from corrupt-input (`422`). In the
  browser, run heavy file-sized work (such as line diffing) off-thread behind
  a hard deadline with a readable fallback that preserves URL state and offers
  a retry, cap rendered decorations and rows, and loop rather than spreading
  file-sized arrays into variadic calls (`push(...rows)`).
- **Single clock for TTLs:** When injecting a `now` clock for deterministic
  tests, enforce expiry against that clock alone — never pair it with a
  library's internal wall-clock TTL.
- **Proxy client-IP precedence and env defaults:** When `TRUST_PROXY` is
  enabled, prefer trusted single-value edge headers (`cf-connecting-ip`,
  `x-real-ip`) before leftmost `x-forwarded-for`, and document edge header
  sanitization (lock origin to Cloudflare when trusting `CF-Connecting-IP`; strip
  `CF-Connecting-IP` on non-Cloudflare proxies). Keep local-default overrides
  like `TRUST_PROXY=false` commented out in `.env.example` when the config
  schema already provides the safe local default and production Compose provides
  `${VAR:-true}`.

## Copy and domain language

- Match `GLOSSARY.md` across all user-facing UI, metadata, and error copy
  (`commit SHA`, `File class`, `Import` for intra-repo file edges vs
  `Dependency` for declared packages, `Community`, and uniform `limit` wording
  rather than internal `cap`).
- Type UI label dictionaries exhaustively over their backend unions
  (`Record<Code, string>` using `import type` from engine/module public
  entrypoints) so `tsc --noEmit` catches unmapped variants.
