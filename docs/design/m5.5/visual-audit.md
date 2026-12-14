# M5.5 Ask visual and accessibility audit

> **Superseded and historical.** The Ask panel and its feed were replaced by the
> World in #60, and the World was then retired in favour of the M6 graph
> workspace and its Ask rail. The current audit is
> [`docs/design/m6/visual-audit.md`](../m6/visual-audit.md). This file is kept
> as the record of the panel's states and copy; the screenshots and
> measurements below describe the retired panel and cannot be regenerated. Ask
> coverage now lives in `e2e/ask-rail.e2e.ts`.

Scope: the Ask bar, the desktop docked panel and the `390x844` phone sheet, and
every `Answer component` (Stat, PackageTable, DependencyTable, TopDependencies,
DependencyBreakdown, DiagnosticGroups, Heading, Note, FollowUps), at 1440x900
and 390x844 in light and dark.

Evidence:

- `screens/ask-<project>-<theme>-<state>.png` — 28 screenshots for the seven
  states (open/starters, breakdown, shared ranking, row-tap dependents, typed
  Stat, follow-up diagnostics, packages).
- `ask-<project>-<theme>-measurements.json` — the numbers below, measured in the
  live DOM.
- The capture spec that produced these files was removed with the panel, so
  there is no command to regenerate them.

## Layout

| Check | Desktop 1440x900 | Phone 390x844 |
| --- | --- | --- |
| Page horizontal overflow (`scrollWidth - clientWidth`) | 0 in all seven states | 0 in all seven states |
| Panel position | docked at x 886, width 432, height 744; summary card x 170, width 644 — 72 px gap (814 to 886), no overlap | full sheet 390x844, equals the viewport |
| One-screen fit (document height ≤ viewport) | 900 = 900 in all states | page behind the sheet is 1433 px tall but body scroll is locked while the sheet is open; the sheet itself is 844 px and its feed scrolls inside |
| Summary Packages table beside the panel | 3 visible columns (Name 188.9, Ecosystem 80.2, Deps 44.1); `scrollWidth - clientWidth` = 0; Path column hidden | 3 visible columns (Name 211.8, Ecosystem 80.2, Deps 32.1); path shown under the name; squeeze 0 |

Fix from review: with the Ask column docked, the Path column squeezed until
"Repository root" broke mid-word ("Reposit / ory root"). The summary's
`PackagesTable` now gives the Path cells the `hidden sm:table-cell` breakpoint
class, so the column is dropped below the `sm` breakpoint; the phone already
repeated the path under the name. No page overflow and no horizontal scroll
inside the card.

## Answer components

| Check | Result |
| --- | --- |
| Breakdown chart | 5 ecosystem groups (npm 3, pip 2, cargo 1, docker 1, go 1); every bar repeated as text and a visually hidden table gives the chart one text alternative |
| Shared ranking | 8 rows, tappable, 35.6 px tall (WCAG 2.2 target minimum 24 px) |
| Dependents table | long name `github.com/go-chi/chi/v5` wraps inside its cell; no horizontal overflow |
| Diagnostics | explicit "No diagnostics were reported for this analysis." — the empty state is words, not a blank |
| Packages | rows 56.1 px on the phone (path under the name), 35.6 px on desktop; every row is a 44 px-high button when it is a chip |
| Long labels | every cell uses `overflow-wrap:anywhere`; the 390 px sheet shows no clipped text in any state |

## Touch and keyboard

| Check | Result |
| --- | --- |
| Smallest dialog button | 44 px in every state on both viewports (FollowUps chips and Stop/Try again were 36 px before this audit and were raised to 44 px) |
| Table row target | 35.6 px interactive row height; meets WCAG 2.2 AA 24 px |
| Keyboard path | Ask bar → Enter opens, input focused, Enter sends, Tab reaches chips and rows, Enter activates a row/chip, Escape closes and returns focus to the bar (verified at the time by the since-removed `e2e/ask.e2e.ts`; no current e2e test covers this panel keyboard path, and the current Ask rail is covered by `e2e/ask-rail.e2e.ts`) |
| Sheet focus trap | Tab and Shift+Tab cycle inside the sheet; body scroll is locked while it is open |
| Live regions | each finished answer is announced politely (`#ask-announcer`); a mid-stream failure and a spent quota are `role="alert"`; unavailable is `role="status"` |
| Reduced motion | the panel's `animationName` is `none` under `prefers-reduced-motion: reduce`, and the answer still renders |

## Colour and themes

Computed from the committed tokens (`src/styles/tokens.css`) with the WCAG
formula. All pairs pass AA for normal text (4.5:1).

| Pair | Light | Dark |
| --- | --- | --- |
| Card text (`--card-ink`) on card (`--card-solid`) | 17.77:1 | 16.63:1 |
| Muted text (`--card-muted`) on card | 6.43:1 | 9.29:1 |
| Accent text (`--accent`) on card | 5.47:1 | 10.24:1 |
| Accent button text (`--accent-ink`) on `--accent` | 5.47:1 | 9.18:1 |
| Warning text (`--warn`) on `--warn-soft` | 6.35:1 | 8.57:1 |
| Danger text (`--danger`) on `--danger-soft` | 5.75:1 | 6.99:1 |

Every surface uses the theme variables; the only literal colour is the phone
sheet's neutral scrim (`rgba(8, 20, 30, 0.28)`), which never carries text.
Screenshots confirm both themes paint the panel, cards, chips, bars and tables
without a light-only or dark-only patch.

## Findings and fixes in this ticket

1. **Path column squeeze beside the docked panel** — fixed by hiding the Path
   column at that width (numbers above).
2. **36 px chips and retry actions** — raised to 44 px to match the starter
   chips and the phone's large-target requirement.
3. **Starter demo showed four plain counts** — replaced with the breakdown,
   shared ranking, diagnostics and package table, keeping one count; the e2e
   fake model now answers each starter, a row tap and a follow-up chip with its
   own program.

Residual, accepted: the comparison is a screenshot audit, not a pixel diff, and
the fake model means no provider latency skews the states.

## Accepted deviations

- **No URL state for a question.** The Web Interface Guidelines ask stateful UI
  to live in the URL; Spec #52 deliberately keeps every `Question` out of the
  URL so a shared or refreshed link can never send one and spend quota
  (user story 34). The panel's open/closed state is component state on the
  summary, not a filter or page.
- **Tappable table rows are `<tr>` with `tabIndex`, `aria-label` and Enter/Space
  handling, not `<button>`.** Keeping the table's row semantics matters more
  than the button element here; the keyboard equivalent and the visible focus
  ring are both present.
- **Global touch defaults** (`touch-action`, tap highlight) come from the M5
  shell and are untouched by this ticket; the Ask surfaces inherit them.
- **AskRow tab stops:** every table row is a tab stop, by design — a person can
  reach any row's question without a mouse.
