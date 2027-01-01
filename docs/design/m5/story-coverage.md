# M5 story coverage

> **Historical.** This describes the screens and tests from before Bloom ([ADR 0013](../../adr/0013-canvas-flowers-for-the-graph.md)). Some of the specs named here are gone. The sky, the old graph, the count-up (30) and the type sizes (24) went with their stories; the others because the `bloom-*` specs and the ones beside them now test the same story in Bloom. The table is not kept up to date.

Every user story in Spec #39, mapped to the browser journey or check that
proves it. `bun run test:e2e` runs each file in the `desktop` (1440x900) and
`mobile` (390x844) projects unless a test says otherwise. "Manual" means a
check recorded in this ticket's screenshots or the review pass, not an
automated assertion.

| Story | Covered by | Notes |
| --- | --- | --- |
| 1 | `e2e/shell.e2e.ts` "loads the entry screen…" | The root is the working tool. |
| 2 | `e2e/entry.e2e.ts` validation and prefill tests; `repository-input` unit tests | `owner/repo` and full links. |
| 3 | `e2e/entry.e2e.ts` "takes the Revision from a /tree/ link…" | Prefill only, never a start. |
| 4 | `e2e/entry.e2e.ts` "keeps Analyze disabled…"; `repository-input` unit tests | Inline alert for host, credentials and extra paths in the browser; every rejected form in the unit tests. |
| 5 | `e2e/entry.e2e.ts` same test | Disabled until valid. |
| 6 | `e2e/entry.e2e.ts` prefill tests; `repository-input/tests/submit.test.ts` | Trimmed and sent as `ref`. |
| 7 | `e2e/entry.e2e.ts` "fills the field from an example…" | |
| 8 | `e2e/entry.e2e.ts` `/` shortcut tests | Also does not hijack typing. |
| 9 | `e2e/entry.e2e.ts` prefill test; `e2e/journeys.e2e.ts` | Links and recent rows never start work. |
| 10 | `e2e/entry.e2e.ts` "works with the keyboard alone…" | One start request under a double press. |
| 11 | `e2e/summary.e2e.ts` "says the result was already saved…"; `e2e/recent.e2e.ts`; `e2e/journeys.e2e.ts` saved-result journey | No progress screen and no event stream. |
| 12 | `e2e/progress.e2e.ts`; `e2e/journeys.e2e.ts` full journey | Its own `/analyses/:id` address. |
| 13 | `e2e/progress.e2e.ts` stages test; `e2e/accessibility.e2e.ts` progressbar | Bar and percentage come from the stream. |
| 14 | `e2e/progress.e2e.ts` asserts the three server-reported work stages in order; `analysis` unit tests map every server stage; `accessibility.e2e.ts` | The list shows only stages the server signals; queued and starting are a status line. Done/current/waiting styling is a manual visual check (screenshots). |
| 15 | `e2e/progress.e2e.ts` "You can leave this page" assertion | |
| 16 | `e2e/progress.e2e.ts` refresh test; `e2e/journeys.e2e.ts` | No second start. |
| 17 | `e2e/recovery.e2e.ts` dropped-stream test; `progress-stream` unit tests | Bounded reconnects with a visible notice. |
| 18 | `e2e/recovery.e2e.ts` reconnect notice text | Says the analysis keeps running on the server. |
| 19 | `e2e/recovery.e2e.ts` exhausted-reconnect test | Stopped state and manual retry. |
| 20 | `e2e/recovery.e2e.ts` accepted-but-failed test; `analysis` unit tests | Terminal status is read from the stored analysis. |
| 21 | `e2e/recovery.e2e.ts` accepted analysis already marked failed | |
| 22 | `e2e/recovery.e2e.ts` failed analysis test; `e2e/accessibility.e2e.ts` | "Analyze again" and "Change repository". |
| 23 | `e2e/summary.e2e.ts` repository, revision and SHA test | |
| 24 | `e2e/summary.e2e.ts` counts test; `e2e/typography.e2e.ts` | |
| 25 | `e2e/summary.e2e.ts` "lists each stored package…"; `summary` unit tests | Name, path, ecosystem and dependency count. Deviation: the stored analysis has no per-package file count, so the table shows the ecosystem instead of a Files column. |
| 26 | `e2e/summary.e2e.ts` diagnostic fixture test | |
| 27 | `e2e/summary.e2e.ts` capped-snapshot test | |
| 28 | `e2e/summary.e2e.ts` already-saved note | |
| 29 | `e2e/summary.e2e.ts` copy-link test | Desktop only for clipboard permissions. |
| 30 | `motion` unit tests; `e2e/accessibility.e2e.ts` reduced-motion summary test | The visible count-up animation itself is a manual visual check. |
| 31 | `e2e/recent.e2e.ts` newest-first and open tests | |
| 32 | `e2e/recent.e2e.ts` public-only note | Now inside the recent card. |
| 33 | `e2e/recent.e2e.ts` loading, empty and error tests | |
| 34 | `e2e/entry.e2e.ts` token field; `e2e/recovery.e2e.ts` private access | |
| 35 | `e2e/recovery.e2e.ts` missing/private repository test | Disclosure opens and token field takes focus. |
| 36 | `e2e/entry.e2e.ts` token never in URL/storage; `e2e/accessibility.e2e.ts` token note | |
| 37 | `e2e/recovery.e2e.ts` right-token and refresh test | Refresh asks for the token again. |
| 38 | `e2e/recovery.e2e.ts` change-token mid-analysis test | Old credential data never returns. |
| 39 | `e2e/recovery.e2e.ts` unknown/expired/wrong-token identical page | |
| 40 | `e2e/recovery.e2e.ts` repository-not-found start error | |
| 41 | `e2e/recovery.e2e.ts` rate-limit countdown test | |
| 42 | `e2e/recovery.e2e.ts` full-queue test | |
| 43 | The three start-error recovery tests assert the upstream marker is absent | No stack traces or upstream bodies. |
| 44 | `e2e/shell.e2e.ts` toggle and persistence test | |
| 45 | `e2e/shell.e2e.ts` saved theme before first paint; system-setting test | |
| 46 | `e2e/sky.e2e.ts` reduced-motion still frame; `e2e/accessibility.e2e.ts` reduced-motion entrance | |
| 47 | `e2e/entry.e2e.ts`; `e2e/recent.e2e.ts` keyboard test; `e2e/accessibility.e2e.ts` every screen | Visible focus ring asserted on every stop. |
| 48 | `e2e/accessibility.e2e.ts` alert and polite live region; `e2e/progress.e2e.ts` stage log | |
| 49 | Every e2e file runs in the `mobile` project; `e2e/accessibility.e2e.ts` overflow matrix; `e2e/recent.e2e.ts` 44 px rows | Other tap-target sizes are a manual visual check. |
| 50 | Production same-origin serving is proven by `e2e/server.ts`; `bun run dev:all` manual check through the Vite proxy | Recorded in the ticket report: `/` and `/api/v1/health` answered on :5173. |
| 51 | `e2e/shell.e2e.ts` deep-link refresh; `e2e/journeys.e2e.ts` deep link with content | |
| 52 | `e2e/sky.e2e.ts` pause/resume and coarser phone grid; `sky` engine unit tests | Frame-rate measurement on a phone is a manual release check. |

Nothing was uncovered then. The manual items are properties that a headless assertion
cannot judge: the exact stage-dot styling, the count-up motion itself (its
final values and reduced-motion path are automated), tap-target sizes beyond the
44 px recent rows, the dev-server check through the Vite proxy, and phone
frame-rate.
