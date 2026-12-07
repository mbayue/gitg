# M4 research: SSE analysis events + Postgres LISTEN/NOTIFY

Scope: `GET /api/v1/analyses/:id/events` (replay rows with `seq > Last-Event-ID`, live rows on NOTIFY, 15 s heartbeat, close after a terminal event). Versions probed: Bun 1.4.5, elysia 1.4.32, @elysiajs/eden 1.4.9, @elysiajs/openapi 1.4.17, pg 8.23.1, local Postgres `gitg_test` (port 5433). Probe scripts lived in `%TEMP%\gitg-m4-sse` (p1–p7); outputs below are verbatim excerpts.

## Recommendations

1. **Route shape:** `async function*` handler. Do every check (token, analysis lookup, ownership) *before the first `yield`* and `throw new ApiProblemError(404, ...)` so the global error handler emits `application/problem+json`. Do not `return status(404, ...)`: that bypasses the error handler and is sent as `application/json` (p6).
2. **Frames:** `yield sse({ id: seq, event: stage, data })`; send `retry` once on the first frame. Heartbeat as an SSE comment by yielding raw bytes `new TextEncoder().encode(': heartbeat\n\n')` (bytes bypass the `data:` wrapper; Eden skips them). `sse()` has no comment field.
3. **Headers:** set `set.headers['cache-control'] = 'no-cache, no-transform'` and `set.headers['x-accel-buffering'] = 'no'` before the first yield. Elysia adds `content-type: text/event-stream` and `transfer-encoding: chunked`.
4. **Disconnect cleanup:** every `await` inside the generator that waits for live events must also resolve on `request.signal` abort. Elysia calls `iterator.return()` on abort, but an async generator parked in an `await` does not run `finally` until that await settles (p1). Unsubscribe in `finally`.
5. **Idle timeout:** Elysia's `listen()` sets Bun `idleTimeout: 30` (Bun default is 10). A 15 s heartbeat keeps the stream alive. Also call `server?.timeout(request, 0)` on this route so a slow heartbeat or a GC pause cannot drop the stream, while other routes keep the 30 s timeout.
6. **OpenAPI:** do not set the `response` hook on this route. Document 200 (`text/event-stream`) and the problem responses in `detail.responses`, following `server/modules/health/index.ts` lines 33–56 and 88–93. Setting `response` makes the plugin discard `detail.responses` (p6). Yields are not validated against `response` anyway.
7. **LISTEN:** one dedicated `pg.Client` (not from the pool) per API process runs `LISTEN analysis_events`, plus an in-process `Map<analysisId, Set<subscriber>>` for fan-out. Writer does `INSERT ... ; SELECT pg_notify('analysis_events', json_build_object('analysisId', id, 'seq', seq)::text)` in the same transaction. Payload is the key only. Subscribers read rows from the table.
8. **Reconnect:** on the listener's `error`/`end`, reconnect with backoff, re-`LISTEN`, then tell every subscriber to catch up from the table (`seq > lastSentSeq`). Notifications sent while the listener was down are lost (p5).
9. **Race-free replay:** subscribe in-process first, then `SELECT ... WHERE seq > $lastEventId ORDER BY seq`, then drain live notifications. Always re-query the table on a notification (`seq > lastSentSeq`) and emit in seq order. That one rule dedupes, fills gaps, and works after reconnect.
10. **Browser client:** Eden Treaty `treaty<App>(url, { headers })` returns an async iterable of `{ id, event, data }` for SSE routes, so it can send `x-github-token` and needs no EventSource. On resume, the client passes `Last-Event-ID` (header) itself.

## 1. Elysia 1.4 SSE

- Docs: generators stream; `sse()` sets `text/event-stream`; headers can only be set before the first yield; returning without yield produces a normal response; "if the user cancels the request, Elysia will automatically stop the generator" ([elysiajs.com/essential/handler](https://elysiajs.com/essential/handler), Stream / SSE / Conditional Stream / Automatic cancellation).
- Source ([src/adapter/utils.ts @1.4.32](https://github.com/elysiajs/elysia/blob/1.4.32/src/adapter/utils.ts), `createStreamHandler`): the first `generator.next()` is awaited **before** the `Response` is built, so a throw or a `return` before the first yield becomes a normal (error) response. Disconnect is handled by `request.signal.addEventListener('abort', () => { end = true; iterator.return?.(); controller.close() })` plus `ReadableStream.cancel() → iterator.return()`. If the generator throws after streaming has started, Elysia only logs it with `console.warn` and closes the stream: no problem+json, and no `onError` call.
- `sse()` ([src/utils.ts @1.4.32](https://github.com/elysiajs/elysia/blob/1.4.32/src/utils.ts)) writes `id:`, `event:` and `retry:` lines (it rejects newlines in id/event and requires a non-negative integer retry), JSON-stringifies non-string `data`, and splits multi-line data into several `data:` lines.

Probe p1 (`app.handle`; with `x-accel-buffering` and `cache-control` set before the first yield; the live loop races `request.signal`):
```
404: 404 application/problem+json {"status":404,"title":"Not Found","detail":"analysis not found"}
headers: 200 { "cache-control": "no-cache, no-transform", "content-type": "text/event-stream", "transfer-encoding": "chunked", "x-accel-buffering": "no" }
body: "id: 1\nevent: analysis.queued\nretry: 3000\ndata: {\"seq\":1}\n\n: heartbeat\n\nid: 2\nevent: analysis.parsing\ndata: {...}\n\nid: 3\nevent: analysis.completed\ndata: {...}\n\n"
log after close: [ "wired finally a" ]
log after abort (wired): [ "wired finally a", "wired finally b" ]
log after abort (naive, generator parked in await): [ "wired finally a", "wired finally b" ]      <- leak
log after the parked await resolves: [ ..., "naive finally" ]
```
The same cleanup holds over a real `Bun.serve` socket. After the client aborts `fetch`, the server sees `request.signal.aborted === true` and `finally` runs (p2: `hang finally aborted=true`).

Gotcha: `app.handle(new Request('http://x/...'))` returned 404 NOT_FOUND for every route. Use `http://localhost/...` in tests.

OpenAPI (p6): when a route sets `response: { 404: problem }` and also `detail.responses: { 200: { content: { 'text/event-stream': ... } } }`, the spec contains only `404` under `application/json`. In `@elysiajs/openapi` `dist/index.mjs`, the operation starts as `{ ...hooks.detail }`, and `if (hooks.response) operation.responses = {}` then overwrites it. Use the `detail.responses` approach from the health module. The same probe showed `return status(404, body)` is sent as `content-type: application/json;charset=utf-8`, and a generator with `response: { 200: schema }` streamed `{"seq":"bad"}` without validating it.

## 2. Eden Treaty

Docs: "Eden will interpret a stream response or Server-Sent Events as an AsyncGenerator" ([elysiajs.com/eden/treaty/response](https://elysiajs.com/eden/treaty/response)). Probes p2/p7 (both real server and `treaty(app)` in-process; headers per call or in the `treaty(url, { headers })` config):
```
eden no token: 401 {"title":"Unauthorized"} null
eden ok status 200 is async iterable: function
  chunk: {"id":1,"event":"analysis.queued","data":{"seq":1}}
  chunk: {"id":2,"event":"analysis.completed","data":{"seq":2}}   (": heartbeat" comment frame skipped)
missing: 404 object {"title":"Not Found","status":404}             (problem+json body parsed into error.value)
```
`id` comes back as a number. The frontend must track the last `id` and send it as `Last-Event-ID` when it reconnects. Eden does not reconnect on its own.

## 3. LISTEN/NOTIFY with node-postgres

PostgreSQL docs ([sql-notify](https://www.postgresql.org/docs/current/sql-notify.html)):
- A NOTIFY inside a transaction is delivered only if the transaction commits. Listeners receive notifications only between their own transactions, so the listener client must never sit in an open transaction.
- Identical channel+payload pairs in one transaction are coalesced into one notification. Distinct payloads are all delivered, in send order, and different transactions are delivered in commit order.
- The payload must be shorter than 8000 bytes by default ("put it in a database table and send the key of the record"). `pg_notify(text, text)` accepts non-constant channel and payload values.
- The queue holds 8 GB. A listener that stays inside a long transaction blocks cleanup.

node-postgres ([apis/client](https://node-postgres.com/apis/client)): a long-lived client "can (and over a long enough time period will) eventually be disconnected while it is idle"; attach `error` and use the `end` and `notification` events. A pooled client is the wrong place for LISTEN: the pool recycles idle clients and hands them to other queries, and the subscription is lost with the connection. Keep one `new Client()` per process.

Channel naming: one static channel `analysis_events` with the key in the payload. Per-analysis channels (`LISTEN analysis_<id>`) would cost one LISTEN/UNLISTEN round trip per subscriber, would need the identifier quoted, and would have to be re-LISTENed one by one after a reconnect.

Probe p5 (Bun, temp table `probe_m4_events_<pid>` created and dropped):
```
A autocommit: [{"channel":"analysis_events","payload":"{\"analysisId\" : \"a1\", \"seq\" : 1}"}] latency<= 52 ms
B before COMMIT: 0
B after COMMIT: [ "{\"analysisId\":\"a1\",\"seq\":2}", "{\"analysisId\":\"a1\",\"seq\":3}" ]   (3 notifies, duplicate coalesced)
C after ROLLBACK: 0
D 8000 bytes: payload string too long
(pg_terminate_backend on listener) listener error event: terminating connection due to administrator command
listener error event: Connection terminated unexpectedly
listener end event
E got while down: 0
E query on dead listener: Client has encountered a connection error and is not queryable
dropped probe_m4_events_4580
```
The dead client cannot be reused. On reconnect, create a new `Client`, `connect()`, `LISTEN`, attach handlers, then catch up every active subscriber from the table. The DB writer and the listener share nothing, so a job worker in another process works unchanged.

## 4. Race-free replay + live

The pattern is subscribe first, then replay, then dedupe by seq. It is safe because events are persisted rows with a monotonic `seq` per analysis. Per stream:
1. Register the subscriber (a wake-up signal) in the in-process map **before** querying.
2. `SELECT * FROM analysis_events WHERE analysis_id=$1 AND seq > $last ORDER BY seq`; emit; set `last` to the highest seq sent.
3. On every wake-up (NOTIFY for this id, or listener reconnect), repeat step 2. Never emit from the payload itself.
4. Stop after a terminal stage, or when step 2 already returns one (the analysis was finished before the client connected).

A notification that arrives between steps 1 and 2 only causes a redundant query. Coalesced or lost notifications are recovered on the next wake-up or reconnect catch-up. Ordering and deduplication come from `seq > last`. Deliver wake-ups without blocking (set a flag or resolve a promise) so that one slow client cannot stall the fan-out loop.

## 5. Limits

- Bun ([bun.com/docs/runtime/http/server](https://bun.com/docs/runtime/http/server), idleTimeout): the default is 10 s, the maximum 255, and 0 disables it. "The idle timer applies while a response is being streamed... use `server.timeout(req, 0)`." Checks run every 4 s, so a connection closes up to 4 s after the limit passes. Elysia's Bun adapter passes `idleTimeout: 30` unless `serve` overrides it (`elysia/dist/adapter/bun/index.mjs`).
- Probes p3/p4 (`idleTimeout: 8`): a silent stream was reset at 8006 ms (`ECONNRESET`). The same silent stream with `server.timeout(request, 0)` completed at 14 s. A stream with a 1 s heartbeat ran 20 s with or without the override, so writes reset the timer. With `idleTimeout: 2` even 1 s heartbeats were reset at about 4 s (4 s check granularity), so do not use tiny values.
- A reverse proxy in front (Dokploy/Traefik, nginx) has its own read timeout. The 15 s heartbeat keeps it alive, and `X-Accel-Buffering: no` turns off nginx buffering.
- Concurrency: each stream holds one HTTP connection and an in-memory subscriber, but no database connection. The only database load is one listener connection per process plus one short pooled query per wake-up. HTTP/1.1 browsers allow about 6 connections per origin, so the UI should keep at most one open stream per tab. Cap concurrent streams per token/IP in the rate limiter, and on graceful shutdown close the streams before `server.stop()`, because in-flight requests otherwise keep `stop()` waiting.
