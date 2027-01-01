# M6 Ask: the one-minute demo

> **Historical.** This describes the WebGL graph workspace from before Bloom ([ADR 0013](../../adr/0013-canvas-flowers-for-the-graph.md)), which is gone together with its tests.

The Burn The Chat buildathon take on the completed public analysis of
[`colinhacks/zod`](https://github.com/colinhacks/zod) (741 files, 9 packages).
It leads with typed questions whose answers combine `FocusGraph` with tables
and drive the live WebGL graph, then shows a table-row tap and a Node
Inspector action answering instantly with no model call, then the
**Graph | Summary** toggle.

Every count shown is read from the stored analysis by the answer components;
the model only chooses which components to show and never writes a number.
Say "the count shown" in narration rather than quoting a figure a fresh
analysis might move.

## Before recording

1. Analyze `colinhacks/zod` on `https://gitg.xyz` and open the completed
   analysis in the graph workspace. No token: Ask hides while a GitHub token
   is in use, and the demo needs typed questions.
2. Warm the two typed questions so the take never waits on the model:

   ```sh
   bun scripts/warm-ask.ts https://gitg.xyz
   ```

   The script analyzes the demo repository, waits for completion, asks each
   typed question below once, and reports status lines only. It never reads
   `.env` or the server key, and spends at most ten model calls (the demo
   uses two); the server cache answers later visitors instantly. A warmed
   answer stays cached for 24 hours, so warm on the day you record and rerun
   the script if more than a day has passed.
3. Keep the privacy line in frame: the question and a short digest go to an
   AI provider — ecosystems, dependency kinds and diagnostic codes, never
   names, paths, messages or counts.
4. Rehearse once on the same analysis you warmed, within 24 hours of warming.

## The take (~60 seconds)

| Time | Do | What should appear |
| --- | --- | --- |
| 0:00 | Open the completed analysis. | The graph workspace: the WebGL graph of zod's files and packages on the left, the rail (**Ask gitg**) on the right. Fit View shows the whole repository. |
| 0:06 | Type: **Which files are the most connected, and what went wrong during parsing?** then press Enter. | The camera flies to the most-connected files and spotlights them; the ledger says `Focused 10: Most connected files`. The answer is one program: `FocusGraph("hubs")`, a **Most connected files** table, then **Parsing diagnostics** groups (or "No diagnostics were reported for this analysis."). "Show the program" says "Written by the model". |
| 0:24 | Type: **Show the blast radius of the biggest hub** then press Enter. | The camera refits to the biggest hub and everything that imports it; the answer shows **Blast radius** grouped by import hop. Again one program, a `FocusGraph` plus a table, chosen by the model from free phrasing. |
| 0:40 | Tap the first **Most connected files** row (or any hub row). | Instantly, with no model call: the row's file is selected on the graph (`data-selected-node` lands on it) and its follow-up answer appears, marked "Written by gitg". |
| 0:47 | Click that node (or a neighbour in the Inspector). Press **Trace blast radius**. | The Node Inspector opens with the file's facts — no model call — and **Trace blast radius** spotlights the reverse-import closure on the graph at once. |
| 0:54 | Click **Summary**, then **Graph**. | The summary (repository card and the count shown for files, packages, dependencies) returns, then the graph comes back with the same view, selection and filters, which live in the URL. |

## What each beat proves

- **Typed questions first:** the model maps free phrasing to components,
  combines a `FocusGraph` stage direction with tables, and orders the answer.
  No fixed menu produces that program.
- **The facts are read, not written:** every count, path and diagnostic
  comes from the stored analysis; the model never sees the numbers.
- **Row tap and Inspector action:** gitg-written answers. They are instant,
  cost no quota, and move the live graph.
- **Leaving is free:** Summary was never replaced; Graph returns with the same
  view, selection and filters.

## If something differs

- **Ask is hidden:** a GitHub token is in use for this visit. Open the
  analysis with no token; Ask is public-only by design.
- **Ask is unavailable, or a typed question waits:** the cache was not warmed
  for this analysis, the warm-up is more than 24 hours old (the cache has
  expired), or the server has no model key. Rerun
  `bun scripts/warm-ask.ts <url>` against the same server; the fixed
  starters, table rows and Inspector actions still work meanwhile.
- **A question is refused (rate-limited):** the per-IP quota or daily cap is
  spent; the rail shows the reset time and the zero-call paths keep working.
  Record later, or from another network.
- **A named file does not light up:** the model named a target the stored
  graph does not hold. The camera stays still and the answer says no
  matching nodes were found — the designed refusal, not a crash. Rephrase
  with the filename exactly as the graph shows it.
- **A count differs from rehearsal:** a fresh analysis of a moved branch
  recounts. Narrate "the count shown" and keep going.
