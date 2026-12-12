# World visual audit

Screenshots and measurements for the M5.5 World (#60, #63, #64). Regenerate with:

```sh
WORLD_VISUAL=1 bunx playwright test e2e/world-visual.e2e.ts
```

Each capture runs against the real API on the `gitg_test` database with `mock/gitg` (a folder World with no bridges), or with the deterministic package World fixture in `e2e/world-fixtures.ts`, at `1440x900` (desktop) and `390x844` (mobile), in both themes. The files are:

- `world-<project>-<theme>-summary.png` — the unchanged summary before entering.
- `world-<project>-<theme>-world-summary.png` — the first World state, with the Summary counts in the card.
- `world-<project>-<theme>-world-island.png` — the root Island tap (`Declared dependencies`).
- `world-<project>-<theme>-world-typed.png` — a typed question answered by the fake model.
- `world-<project>-<theme>-world-package.png` — the package World with its package starters.
- `world-<project>-<theme>-world-package-answer.png` — the most depended-on package answer, written by gitg.
- `world-<project>-<theme>-measurements.json` and `world-<project>-<theme>-package-measurements.json` — bounding boxes and checks for each state.

## Measured checks (all states)

| Check | Desktop 1440x900 | Mobile 390x844 |
|---|---|---|
| Horizontal overflow (`scrollWidth - clientWidth`) | 0 | 0 |
| World page height | 900 | 844 |
| Canvas fade transition (motion allowed) | 0.7 s | 0.7 s |
| Canvas fade transition (reduced motion) | 0 s | 0 s |
| Answer card / ask form overlap | none | none |
| Smallest tap target in the World | 44 px | 44 px |
| Island label inside the viewport | yes | yes |
| Canvas has drawn its first frame | yes | yes |

Dark-theme numbers match the light ones within 0.5 px; the full numbers are in the eight measurements files.

## Card and form boxes (light theme; dark matches)

| Project | State | Answer card (x, y, w, h) | Ask form (x, y, w, h) |
|---|---|---|---|
| desktop | world-summary | 1078, 116, 340, 234.8 | 390, 808, 660, 58 |
| desktop | world-island | 1078, 116, 340, 640 | 390, 808, 660, 58 |
| desktop | world-typed | 1078, 116, 340, 350.1 | 390, 808, 660, 58 |
| desktop | world-package | 1078, 116, 340, 234.8 | 390, 808, 660, 58 |
| desktop | world-package-answer | 1078, 116, 340, 331.3 | 390, 808, 660, 58 |
| mobile | world-summary | 12, 459.3, 366, 234.8 | 12, 752, 366, 58 |
| mobile | world-island | 12, 440.8, 366, 253.2 | 12, 752, 366, 58 |
| mobile | world-typed | 12, 440.8, 366, 253.2 | 12, 752, 366, 58 |
| mobile | world-package | 12, 459.3, 366, 234.8 | 12, 752, 366, 58 |
| mobile | world-package-answer | 12, 440.8, 366, 253.2 | 12, 752, 366, 58 |

The canvas is drawn at the sky's coarse grid (6 px desktop, 8 px mobile) with the same six-stop palette per theme, one reused RGBA buffer, a 20 fps budget, a pause while the tab is hidden and one still frame under reduced motion. No image files are loaded or committed by the World; these PNGs are review artifacts only.
