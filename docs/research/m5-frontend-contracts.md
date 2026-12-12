# M5 research: API contracts, serving, design guidance

Verified against `main` at `2376e55` on 2026-12-08. Sources are the server code and tests; docs links are from the earlier discovery session and were not re-fetched.

## Verified in code

- `POST /api/v1/repositories/:owner/:repo/analyze` returns 200 (cached Analysis) or 202 (`analysisId`, `status`). A failed enqueue is reported as a 202 whose status is `failed` (`analyses.test.ts`, "enqueue recovery", error code `ANALYSIS_ENQUEUE_FAILED`). The client must read the status on every 202.
- `GET /api/v1/repositories` lists public repositories with at least one completed analysis, newest first, opaque signed cursor, `limit` default and maximum from `repository-model`. It is global activity, not personal history.
- `server/app.ts` serves `dist/` through `@elysiajs/static` with `alwaysStatic: true` and no SPA fallback, so a deep link such as `/analyses/<id>` returns 404 today. M5 must add a fallback that never answers `/api/*` paths.
- CORS allows `content-type`, `authorization`, the request-id header and `x-github-token`, and exposes only the request-id header. A same-origin Vite proxy avoids widening it.

## Taken from the earlier discovery transcript (re-verify when the ticket starts)

- SSE: `id` is the sequence number, the `event:` field is the stage name (for example `analysis.queued`), heartbeat comments, first event advertises `retry: 3000`, `Last-Event-ID` replays, terminal events close the stream. Progress 100 also appears on failed and cancelled analyses, so completion is read from `GET /analyses/:id`.
- Eden Treaty 1.4.9 supports custom headers and fetch-based SSE generators but does not reconnect, and its parser is not a full WHATWG SSE parser. Prove the framing with tests before adding an adapter.
- Unknown, inaccessible and expired analyses all return the same 404. Private analyses expire one hour after reaching a terminal state.

## Design guidance

`gemini-frontend-design` (google-gemini/demolab, `skills/gemini-frontend-design/SKILL.md`, Apache-2.0): tools open directly into the workspace, at most two font families and three body sizes, no eyebrows, decorative badges, fake telemetry or nested cards, one primary action per section, explicit transition properties of 140 to 240 ms, `prefers-reduced-motion`, and a desktop plus 390x844 visual check.

Reference sites from the inspo MCP that fit a developer workspace: blocks.team (white, charcoal, one green status accent, Inter), yanhladchenko.com (sidebar app layout, off-white, system sans), mlb.theohtani.com (high contrast, Geist), developerz.ai (near-black, indigo accent, Chivo with Geist Mono). Mobbin references are added when the visual brief is written.
