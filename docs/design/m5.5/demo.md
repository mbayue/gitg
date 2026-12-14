> **Superseded:** the graph workspace replaced the retired "World" (islands). See [`docs/design/m6/demo.md`](../m6/demo.md) for the current one-minute demo.

# M5.5 Ask: the one-minute demo

The Burn The Chat buildathon video (Application track, entries close Dec 20
11:59 PM PT). It runs on the deployed site against the completed public
analysis of [`colinhacks/zod`](https://github.com/colinhacks/zod), so no token
and no private data are involved.

The demo leads with typed questions, because that is where OpenUI composes a
program no fixed menu could: stage directions plus two cards in one answer. The
one tap and the one history restore then show the other half: instant answers,
no model call.

## Before recording

1. Analyze `colinhacks/zod` on `https://gitg.xyz` and wait for the summary. If
   the analysis already exists, open it directly.
2. Warm the typed questions so the take never waits on the model:

   ```sh
   bun scripts/warm-ask.ts https://gitg.xyz
   ```

   The server holds `THESYS_API_KEY` in `.env`; the script never reads it. It
   analyzes the demo repository, waits for completion, then asks each typed
   question below once and reports status lines only. It spends at most ten
   model calls (the demo uses two), and the server's cache answers later
   visitors instantly.
3. Keep the privacy line in frame: the question and a short summary go to an AI
   provider.
4. Rehearse once on the same analysis. Numbers are facts of the stored
   analysis; a new analysis of a moved branch can change them, so record against
   the analysis you warmed.

## The take (~60 seconds)

| Time | Do | What should appear |
| --- | --- | --- |
| 0:00 | Open the analysis summary. | The unchanged summary: repository card, four counts (files, packages, dependencies, diagnostics), packages and dependencies. |
| 0:05 | Press **Ask gitg**. | The summary lifts into the Sea chart. Nine Islands (eight packages plus the repository root) joined by nine workspace dependencies; the card says `colinhacks/zod`, “An island is a package. A bridge is a workspace dependency.”, the same four counts, and the starters: **Who depends on zod?**, **Where do the most files live?**, **What went wrong during parsing?**. |
| 0:12 | Type: **Where do the most files live, and where did parsing go wrong?** then press Enter. | Camera glides to the three largest Islands (`zod`, `@zod/docs`, `repository root`) with file-count badges; the rest dim. Islands holding diagnostics haze with issue badges. The card shows **Largest islands** (a row per Island with its file count) and **Parsing diagnostics** (groups by code with example paths). “Show the program” says “Written by the model”. This is one program: `Focus`, `Haze` and two cards. |
| 0:26 | Type: **Which packages depend on zod, and what does zod contain?** then press Enter. | Camera fits `zod` and the packages that depend on it; `zod` is badged `7 dependents`, each dependent `depends`. The card shows the dependents table followed by **Inside the island**, zod's largest sub-folders with their file counts. Two more cards, one stage direction, one answer. |
| 0:40 | Tap the **@zod/benchmarks** Island label (or any Island). | The label's fixed question answers at once, with no model call: “Written by gitg”, **Declared dependencies**, the dependency table for that package. |
| 0:47 | Tap **v1** in the history strip (the first typed question). | The first world and card return exactly, with no model call: largest Islands focused, diagnostics hazed, the same two tables. |
| 0:54 | Press **Escape** (or **← Back**, or **v0 Summary**). | The Islands sink and the unchanged summary returns, with focus back on the Ask gitg bar. |

## What each beat proves

- **Typed questions first:** the model maps free phrasing to a subject, combines
  `Focus` and `Haze`, chooses two cards, and orders the answer. No template can
  produce that program.
- **The facts are read, not written:** every count, package name, path and
  diagnostic comes from the stored `Analysis` (ADR 0009). The model only chose
  which components to show, and it never sees the numbers.
- **One tap, one restore:** Island taps and history entries are gitg-written
  programs. They answer instantly, cost no quota, and return an identical screen.
- **Leaving is free:** the summary was never replaced; Escape returns to it.

## If something differs

- **Ask is unavailable:** the card says so while the starters still answer from
  the cache; the server has no `THESYS_API_KEY`. Set it in `.env` and restart.
- **A typed question waits too long:** the cache was not warmed for this
  analysis. Rerun `bun scripts/warm-ask.ts <url>` against the same server.
- **A question is refused (HTTP 429):** the per-IP quota or the daily cap is
  spent; the card shows the reset time and the starters keep working. Record
  later, or from another network.
- **A name does not light up:** the model copied an Island name the World does
  not hold. The camera stays still and the card says the name was not found;
  that is the designed refusal, not a crash.
