# World visual audit

Screenshots and measurements for the M5.5 World walking skeleton (#60). Regenerate with:

```sh
WORLD_VISUAL=1 bunx playwright test e2e/world-visual.e2e.ts
```

Each capture runs against the real API on the `gitg_test` database with `mock/gitg`, at `1440x900` (desktop) and `390x844` (mobile), in both themes. The files are:

- `world-<project>-<theme>-summary.png` — the unchanged summary before entering.
- `world-<project>-<theme>-world-summary.png` — the first World state, with the Summary counts in the card.
- `world-<project>-<theme>-world-island.png` — the root Island tap (`Declared dependencies`).
- `world-<project>-<theme>-world-typed.png` — a typed question answered by the fake model.
- `world-<project>-<theme>-measurements.json` — bounding boxes and checks for each state.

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

## Card and form boxes

| Project / theme | State | Answer card (x, y, w, h) | Ask form (x, y, w, h) |
|---|---|---|---|
| desktop light | world-summary | 1078, 116, 340, 234.8 | 390, 808, 660, 58 |
| desktop light | world-island | 1078, 116, 340, 640 | 390, 808, 660, 58 |
| desktop light | world-typed | 1078, 116, 340, 350.1 | 390, 808, 660, 58 |
| mobile light | world-summary | 12, 459.3, 366, 234.8 | 12, 752, 366, 58 |
| mobile light | world-island | 12, 440.8, 366, 253.2 | 12, 752, 366, 58 |
| mobile light | world-typed | 12, 440.8, 366, 253.2 | 12, 752, 366, 58 |

Dark-theme boxes match the light ones within 0.5 px; the full numbers are in the four measurements files.

The canvas is drawn at the sky's coarse grid (6 px desktop, 8 px mobile) with the same six-stop palette per theme, one reused RGBA buffer, a 20 fps budget, a pause while the tab is hidden and one still frame under reduced motion. No image files are loaded or committed by the World; these PNGs are review artifacts only.
