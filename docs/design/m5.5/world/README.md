# World visual audit

> **Superseded and historical.** The World was retired in favour of the M6
> graph workspace and its Ask rail. Its capture spec (`e2e/world-visual.e2e.ts`)
> and fixture (`e2e/world-fixtures.ts`) no longer exist, so the screenshots and
> measurements in this folder cannot be regenerated; they are kept only as the
> record of the World's states. The current audit is
> [`docs/design/m6/visual-audit.md`](../../m6/visual-audit.md).

Screenshots and measurements for the M5.5 World (#60–#66). At the time they
were generated with:

```sh
WORLD_VISUAL=1 bunx playwright test e2e/world-visual.e2e.ts
```

Each capture runs against the real API on the `gitg_test` database with
`mock/gitg` (a folder World with no bridges), or with the deterministic package
World fixture in `e2e/world-fixtures.ts`, at `1440x900` (desktop) and `390x844`
(mobile), in both themes. That is 28 screenshots: seven states per project and
theme. The files are:

- `world-<project>-<theme>-summary.png` — the unchanged summary before entering.
- `world-<project>-<theme>-world-summary.png` — the first World state, with the Summary counts in the card.
- `world-<project>-<theme>-world-island.png` — the root Island tap (`Declared dependencies`), the compact dependency card and its badge.
- `world-<project>-<theme>-world-largest.png` — the largest-Islands answer: gitg-written file-count badges and the dimmed rest of the World.
- `world-<project>-<theme>-world-typed.png` — a typed question answered by the fake model.
- `world-<project>-<theme>-world-package.png` — the package World with its package starters.
- `world-<project>-<theme>-world-package-answer.png` — the most depended-on package answer, written by gitg, with `depends` / `<n> dependents` badges and the dropped repeated column.
- `world-<project>-<theme>-measurements.json` and `world-<project>-<theme>-package-measurements.json` — bounding boxes and checks for each state.

## Measured checks (all states)

| Check | Desktop 1440x900 | Mobile 390x844 |
|---|---|---|
| Horizontal overflow (`scrollWidth - clientWidth`) | 0 | 0 |
| World page height | 900 | 844 |
| Canvas fade transition (motion allowed) | 0.7 s | 0.7 s |
| Canvas fade transition (reduced motion) | 0 s | 0 s |
| Answer card / ask form overlap | none | none |
| Visible Island label / answer card overlap | none | none |
| Smallest tap target in the World (buttons and the program disclosure) | 44 px | 44 px |
| Island label inside the viewport | yes | yes |
| Canvas has drawn its first frame | yes | yes |

Dark-theme numbers match the light ones within 0.5 px; the full numbers are in the eight measurements files.

## Card and form boxes (light theme; dark matches)

| Project | State | Answer card (x, y, w, h) | Ask form (x, y, w, h) |
|---|---|---|---|
| desktop | world-summary | 1078, 116, 340, 234.8 | 390, 802, 660, 58 |
| desktop | world-island | 1078, 116, 340, 640 | 390, 802, 660, 58 |
| desktop | world-largest | 1078, 116, 340, 501.5 | 390, 802, 660, 58 |
| desktop | world-typed | 1078, 116, 340, 326.1 | 390, 802, 660, 58 |
| desktop | world-package | 1078, 116, 340, 234.8 | 390, 802, 660, 58 |
| desktop | world-package-answer | 1078, 116, 340, 359.3 | 390, 802, 660, 58 |
| mobile | world-summary | 12, 459.3, 366, 234.8 | 12, 746, 366, 58 |
| mobile | world-island | 12, 440.8, 366, 253.2 | 12, 746, 366, 58 |
| mobile | world-largest | 12, 440.8, 366, 253.2 | 12, 746, 366, 58 |
| mobile | world-typed | 12, 440.8, 366, 253.2 | 12, 746, 366, 58 |
| mobile | world-package | 12, 459.3, 366, 234.8 | 12, 746, 366, 58 |
| mobile | world-package-answer | 12, 440.8, 366, 253.2 | 12, 746, 366, 58 |

On a phone the card is a bottom sheet anchored above the sideways-scrolling
chips and the ask bar; it never covers a visible Island label, and the page
itself stays 844 px with no horizontal scroll.

The canvas is drawn at the sky's coarse grid (6 px desktop, 8 px mobile) with the same six-stop palette per theme, one reused RGBA buffer, a 20 fps budget, a pause while the tab is hidden and one still frame under reduced motion. No image files are loaded or committed by the World; these PNGs are review artifacts only.

## Review fixes in #65

1. **Dimmed Island labels** use `--fg-muted` on an opaque-ish plate
   (`--label-plate`) instead of 38% opacity. Worst case over the darkest sea
   stop: light `--fg` 13.62:1, light `--fg-muted` 9.65:1, dark `--fg` 12.04:1,
   dark `--fg-muted` 9.90:1 — all above AA for normal text.
2. **Islands under the card:** the engine paints and labels only Islands whose
   whole coast sits in the card-free area (`worldFreeRect`); a label that would
   still cross the card, history strip or ask bar is moved beside or above it
   and is hidden from the tab order while it is not framed. Every visible label
   is measured clear of the card in each captured state.
3. **Badges on gitg answers:** template answers resolve through the same
   `resolveStage` the model's `Focus`/`Haze` uses, so the target says
   `<n> dependents` and each dependent says `depends`; declared-dependency
   answers show the card's dependency count (`8 dependencies` above the eight
   rows). Model and gitg answers therefore share one badge vocabulary.
4. **BridgeTable:** when a list is filtered by one Island, the repeated target
   (or source) column is dropped and the remaining column is headed `Island`.
   The count line still states how many packages or bridges there are.
5. **DependencyTable:** at card width the Kind, Ecosystem, Package and Manifest
   columns merge under the dependency name (and the Package column disappears
   when a package filter makes it constant). The card never scrolls sideways
   and visible cells break at word boundaries (`overflow-wrap: break-word`), not
   inside a word.

The old side panel and its feed are gone (#60); the World card owns every Ask
state (thinking, stop, retry, rate limit with reset time, unavailable while the
fixed starters still work) with the copy audited in #58. Polite announcements
come from `#world-announcer`; answer errors and both Ask notices are
`role="alert"`.

## Web Interface Guidelines audit (#66)

Reviewed `src/app/routes/analysis/world-view.tsx`,
`src/modules/answer/world-parts.tsx` and the captures above against the Vercel
[Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines).
Every visible state was checked at both viewports in both themes.

| Rule group | Result |
|---|---|
| Canvas and labels | Canvas is `aria-hidden` and unfocusable; every Island label is a native button with an `aria-label`; focused and dimmed labels use the audited plates and colours from #65. |
| Focus and keyboard | Every control keeps a `focus-visible` outline; the ask input has a real label, the card scrolls with `overscroll-behavior: contain`, and the World is fully reachable by Tab, Enter and Escape. |
| Headings and regions | The World has one visually hidden `h1` (repository name) above the card's `h2`/`h3`, so the heading outline never starts at level 2. Copy uses `…`, curly quotes and `tabular-nums`. |
| Motion | Only `opacity` and `background-color` transition, with explicit properties; the canvas is one still frame under `prefers-reduced-motion`; the 700 ms entry is not blocking. |
| Touch and layout | Buttons and rows are at least 44 px; the phone card is a bounded bottom sheet above the ask bar with safe-area padding; chips scroll sideways; no horizontal overflow in any capture. |
| Content handling | Long Island names and table cells wrap at word boundaries (`break-word`), empty tables, no bridges, no diagnostics and a capped World each have a words-only state. |
| Forms | The single input has a label, `name`, `autocomplete="off"`, a character count and an empty-input refusal; the count now sits on a pill plate instead of the sea. |

Three findings were fixed in this ticket:

1. **Character count contrast:** `0/300` used `--card-muted` directly over the sea
   and was near-invisible. It now uses `--fg` on the same `--pill` plate as the
   chips.
2. **Directionless model answers:** an answer with no stage directions left the
   Islands glowing but dropped their badges. The prior badges are now inherited,
   so the World truly stays as it was until the next direction.
3. **Missing page heading:** entering the World unmounted the summary's `h1`;
   the World now carries its own visually hidden `h1` for the repository.

Deliberate exceptions, both from the design: the history strip is in memory and
not in the URL (answers are not shareable), and the send button is disabled for
empty input (the copy refuses empty questions rather than failing a request).

## Superseded material

`docs/design/m5.5/visual-audit.md` and the screenshot set in
`docs/design/m5.5/screens/` (with the `ask-*-measurements.json` files beside
them) document the retired side panel and feed. They are kept as the record of
the copy and states that moved into this card. Both they and this folder are
historical; the current audit is `docs/design/m6/visual-audit.md`.
