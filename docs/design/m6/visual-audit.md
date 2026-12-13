# M6 graph workspace visual audit

Scope: the completed-analysis workbench (`/analyses/:id`) — `graph-workspace`,
`graph-toolbar`, `node-inspector`, `ask-rail`, `summary-view`, `src/modules/graph/`,
and the answer tables they render — at desktop 1440×900 and mobile 390×844, in
light and dark themes, against `mock/gitg` with the injected fake Ask model.
Guidelines: the Vercel Web Interface Guidelines (`web-interface-guidelines`)
applied by hand to those files, plus the measurements below.

## Measurements

Per state, per project/theme: horizontal overflow (`scrollWidth − clientWidth`),
document height vs viewport height, graph canvas size, and rail ink/muted
contrast against the rail surface. Full JSON:
`graph-<project>-<theme>-measurements.json` beside this file.

| Project | Theme | States | Max horiz. overflow | Doc height = viewport | Ink contrast | Muted contrast |
| --- | --- | --- | --- | --- | --- | --- |
| desktop | light | overview, inspector, complexity-legend, ask-table, focusgraph, summary | 0 | 900 = 900 | 17.2:1 | 6.9:1 |
| desktop | dark | same 6 | 0 | 900 = 900 | 15.9:1 | 8.1:1 |
| mobile | light | same 6 + sheet-peek, sheet-expanded | 0 | 844 = 844 | 17.2:1 | 6.9:1 |
| mobile | dark | same 8 | 0 | 844 = 844 | 15.9:1 | 8.1:1 |

Summary state has no graph canvas (the canvas is unmounted); its ink contrast
is 17.8:1 (light) / 16.6:1 (dark) against the summary surface, and muted text
there is measured by the existing summary contrast test rather than here.

Screenshots: `screens/graph-<project>-<theme>-<state>.png` (26 frames).

## Findings and fixes

1. **Focused nodes illegible on the short mobile stage (fixed).** After an Ask
   answer focused ~10 hubs on 390×844 (peek stage ≈390×200 CSS px), Sigma drew
   them ~2 px across: the framing ratio used only the largest span against a
   square stage, and nothing floored the drawn radius. `framedCameraTarget`
   now takes the usable stage aspect (padding excluded), and focused/selected
   nodes keep a 4–5 px drawn radius floor via `minNodeSizeForScale`. Unit
   tests in `src/modules/graph/tests/display-graph.test.ts`; the mobile
   focusgraph screenshot shows the hubs at legible size with labels.
2. **No horizontal overflow, no clipping, height locked (verified).** Every
   state measures 0 overflow and document height equals viewport height at
   both viewports. The toolbar scroll strip (`wb-scroll-strip`) scrolls
   internally on mobile, as the complexity-legend frame shows.
3. **Contrast (verified).** Rail ink and muted text clear 4.5:1 in both themes
   (table above); the existing `accessibility.e2e.ts` workbench contrast test
   gates the same pair on every run.
4. **Guideline pass (no changes needed).** Icon-only buttons carry
   `aria-label`s; the Ask input is labelled; table rows are focusable with
   Enter/Space and a `focus-visible` outline; state (view, filters, overlay,
   selection) lives in the URL; transitions name their properties; the sheet
   uses `overscroll-contain`, `touch-none` on its drag handle only, and
   `env(safe-area-inset-bottom)`; `color-scheme` is set per theme; counts use
   `tabular-nums`; a skip link targets the stage; headings nest h1 → h2 → h3.

One known cosmetic note, not fixed here: on the mobile focusgraph frame the
focused cluster sits slightly high-left of the short stage because framing
centres on the cluster while the stage is only 200 px tall — acceptable, and
the nodes are legible.

## Regenerate

```sh
bunx vite build
GRAPH_VISUAL=1 bunx playwright test e2e/graph-visual.e2e.ts
```

Without `GRAPH_VISUAL=1` the spec skips and writes nothing.
