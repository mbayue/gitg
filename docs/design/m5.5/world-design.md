# Ask gitg: the repository world

> **Superseded and historical.** The World was retired ([ADR 0010](../../adr/0010-world-overview-on-the-sky-canvas.md)), and Bloom now draws the `Repository` ([ADR 0013](../../adr/0013-canvas-flowers-for-the-graph.md)).

Design for the M5.5 redesign of Ask gitg (Spec #52). It replaces the Spec's "panel beside the summary" decision. The prototype it came from is `world-prototype.html` in this folder (open it in a browser; it draws the real stored analysis of `colinhacks/zod`, with scripted answers instead of a model).

## Intent

Ask gitg is the buildathon entry (Burn The Chat, Application track, entries close Dec 20 11:59 PM PT). The leading entries share one idea: the answer is a screen, not a chat. The goal is an answer that surprises voters as well as judges, and that is still useful the next day.

The surprise: pressing **Ask gitg** turns the summary into a pixel-art world of the repository. Islands are parts of the repository; bridges are how they depend on each other. Every question re-stages the world: the camera glides, islands light up, a card pins the exact facts. It grows out of the dithered sky gitg already has, so it looks native rather than bolted on.

The rule that keeps it trustworthy is unchanged (ADR 0009): the model only decides what to show. Every number, name and path on screen is read from the stored analysis.

## Goals

- Pressing Ask gitg on a completed public analysis enters the world; leaving returns to the unchanged summary.
- Every repository gets a readable world (3 to 12 islands), whether it is a monorepo or a single package.
- A question changes the whole screen: camera, highlighted islands and bridges, the answer card, and the next-question chips.
- Tapping an island, a table row or a chip asks the next question. Typing is optional.
- The same look in dark and light, desktop and `390x844`, with reduced motion respected.
- A one-minute demo on `colinhacks/zod` that reads clearly in a video.

## Non-goals

- The M6 explorer (file-level graph, file tree, CodeMirror). The world is a package and folder overview; M6 still builds the Sigma file graph.
- Conversation memory, saving answers, sharing an answer by link.
- Private repositories (Ask stays public-only).
- Free camera control (pan and zoom by drag or wheel). The camera moves only when an answer directs it. Left to M6.

## Anti-goals (a failure even if it works)

- A chat transcript: stacked bubbles or a scrolling feed of answers.
- Any number, name or path that the model wrote rather than the stored analysis.
- A world that is a single island, or an unreadable swarm.
- Motion that makes people wait: a transition that holds up reading.
- Art that does not match gitg: image files, a different palette, smooth gradients instead of the 6px Bayer dither.

## Constraints

- Free Gateway tier: about 100 model calls a day. Starter answers are served from the answer cache; the world itself costs no model call.
- The model output is OpenUI Lang in cloud mode with no tools (ADR 0009). The world is directed by components the model names, never by coordinates it writes.
- The graph snapshot can be large (the zod snapshot is about 740 KB of JSON; caps are 15,000 nodes and 100,000 edges). The browser must not download it to draw a world of at most 12 islands.
- `GET /repositories/:owner/:repo/graph` resolves the live branch head, so it 404s when the head moved since the analysis. The world must read by analysis id.
- Module boundaries: `server/engines/graph` stays pure (no Elysia, Drizzle, React or AI SDK).

## Decisions

### Entering and leaving

- The summary opens exactly as today. Nothing changes for someone who never asks.
- Pressing the Ask gitg bar starts one continuous transition: the summary card fades and lifts, the sky canvas tilts down to the sea, islands surface. About 700 ms (my call; a scene change, not a UI micro-interaction). Reduced motion: an instant swap to a still frame.
- The world's first state is "Summary": the four counts from the summary card move into the answer card, so nothing the person just read disappears.
- Leaving: the "Summary" entry in the history strip, a Back control, or Escape. The islands sink and the summary card returns.
- The Ask gitg bar stays hidden for analyses opened with a GitHub token (unchanged).

### What an island is

The world is built from the stored graph by a fixed, deterministic rule:

1. **Monorepo:** when the analysis has three or more `Package`s in distinct folders, islands are `Package`s and bridges are `depends_on` edges (workspace dependencies).
2. **Otherwise:** islands are the top-level folders of the repository, and a bridge joins two folders when files in one import files in the other; its weight is the number of such imports.
3. **One folder dominates:** if one folder holds more than 80% of the files, the rule steps into it (for example `src/routes`, `src/adapters`), up to four levels deep.
4. **Too few:** if the rule still gives fewer than 3 islands, it keeps stepping deeper past four levels; if that still gives fewer than 3, islands are file kinds (source, tests, docs, config). The world never shows one lonely island. *(my call)*
5. **Size:** at most 12 islands, largest first; the rest merge into one "everything else" island. Files at the repository root belong to a "repository root" island when there are any.
6. An island's size is its file count. Its shape is derived from its path, so the same island always looks the same.

Checked against stored analyses on Dec 12:

| Repository | Level | Islands | Bridges |
|---|---|---|---|
| `colinhacks/zod` | packages | 9 | 9 workspace dependencies (7 into `zod`) |
| `elysiajs/elysia` | folders | `test` 180, `example` 47, `src` 40, `.github` 8 | `test → src` 178 imports, `example → src` 40 |
| `mock/gitg` | folders | `src`, `services`, `internal`, `.github`, `assets`, `cmd` | none |

The answer card says which level the world uses ("An island is a package" or "An island is a folder"), so nobody has to guess.

### The world projection (server)

- A pure function in the graph engine turns one graph snapshot into the world: the level, up to 12 islands (key, label, kind, file count, path prefix, and its largest sub-folders with their file counts), bridges (from, to, weight) and the mapping from each diagnostic's path to its island. Deterministic, no I/O, unit-tested on fixture graphs.
- In a package world, a bridge is one `depends_on` edge between two packages, so "who depends on X" counts packages, not dependency rows (a package that lists X as both dev and peer is one bridge). Badges and cards use the same count.
- A route serves it by analysis id: `GET /api/v1/analyses/:id/world`. It follows the same scope rules as `GET /analyses/:id` (a private or unknown analysis is the neutral 404) and needs no model call. The payload is small (a few KB).
- Island positions are computed in the browser from the island keys (seeded layout), not stored.

### The look

- Variant: **Sea chart** (top-down). It read most clearly in the prototype: every island and bridge is distinct, and it is the natural overview for M6.
- Drawn on the existing sky canvas module: same palette tokens per theme, same 6px Bayer dither (8px on phones), same 20 fps budget, pause when hidden, one still frame under reduced motion. No image files.
- Islands: dithered land with a sand coast and shallows. Highlighted islands get an accent coast ring; others dim. Bridges are dotted sea lanes; highlighted ones are accent-coloured and flow toward the island they depend on. Diagnostics show as a warm haze over the islands they belong to.
- Labels and badges are HTML over the canvas (accessible, crisp text), positioned from the projection. Labels are buttons: tapping one asks what that island depends on, or what it contains in folder worlds.
- The camera fits the focused islands into the area left free by the header, the answer card and the ask bar.

### The answer

- An `Answer program` now has two parts: **stage directions** for the world and the **card** for the facts.
- New stage-direction components, each naming *what* to show; the world resolves *which* islands from the stored data:
  - `Focus` with one subject: the dependents of a named island, what a named island depends on, the largest islands, or one named island.
  - `Haze("diagnostics")` to show where parsing problems are.
- The card uses the existing `Answer components` (`Stat`, `PackageTable`, `DependencyTable`, `TopDependencies`, `DependencyBreakdown`, `DiagnosticGroups`, `Heading`, `Note`) plus two new ones that read the world data *(my call)*:
  - `IslandTable`: islands with their file counts (optionally the largest only), or what one named island contains (its largest sub-folders and their file counts).
  - `BridgeTable`: the islands that depend on or import a named island, or that it depends on or imports, with weights in folder worlds.
- `FollowUps` changes from free text to fixed question templates: a question kind (dependents of, depends on, contains, largest, imports most, diagnostics) plus an island key. The chip's wording is gitg's; the model only chooses *(my call)*.
- A program with no stage directions leaves the world as it was and only changes the card.
- Unknown or invalid stage directions are dropped like any invalid component; the world stays where it was.
- A question the world cannot show is answered with a `Note` and `FollowUps`, and the camera does not move.

### Who writes which program

- **gitg writes the program** for the fixed menu: starter chips, island taps, row taps and follow-up chips. Each is a question kind plus an island, so the program is built deterministically in the browser from the same components and drawn by the same OpenUI renderer. Instant, no model call, no quota.
- **The model writes the program** for every question typed in the person's own words: it maps free phrasing to the right subject, combines components (for example `Focus` on the largest islands plus `Haze("diagnostics")` plus two cards), chooses emphasis and order, writes the heading, picks follow-up templates, and redirects questions the analysis cannot answer.
- The digest the model sees gains one word, the world level ("packages" or "folders"). Island names and paths stay out of the prompt (ADR 0009 unchanged). `Focus` resolves names loosely in the browser (case-insensitive, last path segment, partial name); no match leaves the camera still and the card says so *(my call)*.
- "Show the program" labels each answer "written by gitg" or "written by the model".
- The demo video leads with typed questions, where OpenUI does work no template can.

### Around the answer

- **History strip** under the header: `v0 Summary`, `v1 <question>`, … Tapping one restores that world and card with no model call. In memory only.
- **Next questions:** under the ask input, up to three chips: before the first question, the starter questions; afterwards, the program's `FollowUps` if any, topped up from starters not yet asked. Fixed text, not model text.
- **Input** pinned at the bottom, the only text box. Character count and empty-input refusal as today.
- **"Show the program"** disclosure on the card: the OpenUI Lang of the current answer. Small, for curious viewers and judges.
- States (thinking, cancel, retry, rate limited, unavailable) keep their current behaviour and copy, shown in the card.
- Phones: the world fills the screen, the card is a bottom sheet over the lower third, chips scroll sideways.

### Starter questions

Rewritten for the world, all answerable from the stored analysis in both levels:
- Monorepo: "Who depends on `<most depended-on package>`?", "Where do the most files live?", "What went wrong during parsing?", "What does `<largest package>` depend on?"
- Folder world: "Where do the most files live?", "Which folders import each other most?", "What went wrong during parsing?", "What does `<largest folder>` contain?"
- Every starter is a fixed template, so gitg writes its program and it costs no model call.

The named island in a starter is chosen deterministically from the world data.

## If time runs short

Cut in this order *(my call)*: 1. "Show the program", 2. the history strip, 3. folder-world starters beyond the first two. Never cut: the package world, folder worlds, both themes, phones.

## Left to the builder

- Exact easing and durations inside the transition, within "about 700 ms, never blocking reading".
- The seeded layout algorithm, as long as it is deterministic, keeps islands apart and keeps the most connected island near the centre.
- How the card and labels avoid overlapping on small screens.
- Whether "everything else" is drawn as one island or a scatter of rocks.
- Test seams follow the Spec: pure unit tests for the world projection, route tests through `app.handle`, golden programs through the Renderer, Playwright journeys against `mock/gitg` with the fake model.
