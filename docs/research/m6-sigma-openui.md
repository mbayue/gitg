# M6a Research: Sigma.js v4.1.0, ForceAtlas2, Resizable Split Panels & Headless WebGL

Primary-source technical notes for pairing the Sigma.js v4.1.0 WebGL `Graph` `Workspace` with OpenUI `Answer` programs (`Stage direction`s). See the 2026-12-13 amendment at the end for the v4.1.0 APIs as implemented.

## 1. Sigma.js v4.1.0 + Graphology + React 19 Lifecycle

- **Mutable Graphology ref:** Keep the `MultiDirectedGraph` instance in a mutable React ref (never re-instantiating `new Sigma(...)` when focus, hover, or filter state changes). Sigma listens to Graphology events internally and schedules GPU buffer updates only when graph topology or attributes mutate.
- **CPU-side reducers (`nodeReducer` / `edgeReducer`):** Dynamic focus, dimming, neighbor highlighting, and hover emphasis run in `nodeReducer` and `edgeReducer` configured on `Sigma` rather than mutating Graphology attributes. Keep reducer callbacks allocation-light (`Set` membership checks, precomputed color/token lookups) because they execute on every frame/camera move during Sigma's process pipeline.
- **React 19 Strict Mode cleanup:** React 19 double-invokes mount effects in development. Pass `allowInvalidContainer: true` when initializing during split-panel layout measurement, and synchronously call `sigma.kill()` followed by `graph.clear()` in the `useEffect` cleanup function so WebGL contexts, event listeners, and animation frames never leak.
- **Camera & reduced motion:** Camera fly-to transitions read `window.matchMedia('(prefers-reduced-motion: reduce)').matches` and force `duration: 0` when reduced motion is enabled.

## 2. Organic Cluster Layout (`graphology-layout-forceatlas2`)

- **Initial coordinates prerequisite:** `ForceAtlas2` requires non-overlapping initial `x`/`y` attributes on every node (it cannot separate nodes that all start at `{ x: 0, y: 0 }`). Assign deterministic `Community`-ring initial coordinates synchronously on the graph snapshot so the canvas paints cleanly on frame 1 with zero blank flash (and remains deterministic under `prefers-reduced-motion: reduce`).
- **Off-thread Barnes-Hut refinement:** Use `graphology-layout-forceatlas2/worker` (`FA2Layout`) with `barnesHutOptimize: true` ($O(n \log n)$ repulsion instead of $O(n^2)$) for multi-thousand-node repositories (`colinhacks/zod`, `facebook/react`). Run for a bounded settle window (~120 iterations / ~1.5s; as built, ~100 iterations, see the amendment), skip the worker when `prefers-reduced-motion: reduce` is active, and call `layout.kill()` on unmount.

## 3. Resizable Split Workbench (`react-resizable-panels`)

- **v4 vs v2/v3 API break:** `react-resizable-panels` v4 renamed `PanelGroup` → `Group` (with `orientation="horizontal"` replacing `direction="horizontal"`) and `PanelResizeHandle` → `Separator`, while v2/v3 use `PanelGroup` and `PanelResizeHandle`. Verify the exact installed major version and exports right after installing `react-resizable-panels` in the root slice (`G1`).

## 4. Playwright Headless Chromium WebGL

- **SwiftShader flags:** Modern headless Chromium disables hardware GPU drivers and blocks automatic CPU WebGL fallbacks unless explicitly enabled. Launch Chromium in `playwright.config.ts` with:
  `['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']`
- **Deterministic test hooks:** Pair real WebGL canvas rendering with keyboard-accessible Search-and-jump and read-only DOM state attributes (`data-graph-nodes`, `data-focused-nodes`, `data-selected-node`) on the graph surface so E2E tests verify node selection, camera focus, Reset/Fit View, filters, Node Inspector, and OpenUI `FocusGraph` deterministically without fragile pixel reading.

## 5. Immutable Graph Route (`GET /api/v1/analyses/:id/graph`)

- Mirrors the deliberate envelope exception in `GET /api/v1/repositories/:owner/:repo/graph` so stored gzipped `graph_snapshots` bytes are streamed verbatim when `Accept-Encoding: gzip` is sent (or `Bun.gunzipSync` once otherwise), while resolving by immutable `analysisId` instead of a live branch ref so open views never `404` when a branch head advances.
- Uses the exact same scope-isolation rules and neutral `404` as `GET /api/v1/analyses/:id`, returns `Vary: Accept-Encoding, x-github-token`, `ETag` + `If-None-Match`/`304`, and `Cache-Control: public, no-cache` for public analyses so every reuse revalidates the scope check through a cheap `304` (`private, no-store` when a GitHub token header is present).

## Amendment (2026-12-13): Sigma v4.1.0 APIs as implemented

- **Adopted version:** `sigma@4.1.0` (not v3). The workspace initializes `new Sigma(display, container, { settings: { allowInvalidContainer: true, enableNodeDrag: true, labelRenderedSizeThreshold: 3, labelDensity: 0.7, minEdgeThickness: 1, stagePadding: 48 }, primitives: ... })`, so nodes drag natively and a plain click (no drag) still fires `clickNode` selection.
- **Directed edge arrowheads:** `extremities: [extremityArrow()]` and `defaultHead: 'arrow'` from `sigma/rendering`, spread over `DEFAULT_PRIMITIVES`/`DEFAULT_EDGE_PRIMITIVES` from `sigma/primitives`. All `sigma`/`sigma/*` imports stay inside `src/modules/graph/sigma-graph.tsx` so pure Bun unit tests never load the WebGL renderer.
- **Labels & backdrops:** WebGL2 SDF labels render below nodes (`labelPosition: 'below'`, `labelSize: 11`) with theme-aware `labelColor` and hover/selected backdrops (`backdropColor`, `backdropBorderColor`, `backdropPadding`); reducers return `Partial<NodeDisplayData>` / `Partial<EdgeDisplayData>` with theme-aware edge colors and backdrop-blended fading for dimmed nodes/edges.
- **Layout:** `graphology-layout-forceatlas2/worker` (`FA2WorkerLayout`) refines positions off the main thread with `barnesHutOptimize: true` on every graph (`scalingRatio: 18`, `gravity: 0.6`, `adjustSizes: true`, `slowDown: 2`). Each run stops at whichever comes first: about 100 iterations (counted through the worker's `outputReducer`) or the 1.5 s settle timer (600 ms after a node drag). Layout is skipped under reduced motion, for graphs of one node, and above 10,000 display nodes. Only when the worker cannot start does a main-thread fallback run: 60 `ForceAtlas2.assign` iterations sliced 3 per animation frame, so input never blocks. Deterministic community-ring coordinates paint frame 1. This replaces the ~120-iteration plan in section 2.
