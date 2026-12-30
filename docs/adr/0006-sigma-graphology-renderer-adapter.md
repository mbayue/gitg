# Graphology, Sigma.js v3 WebGL renderer adapter, and CodeMirror 6 inspector

Status: accepted, renderer superseded by [ADR 0013](./0013-canvas-flowers-for-the-graph.md). The CodeMirror 6 and state decisions stand. Sigma.js stays in use until Bloom replaces today's graph.

We decouple graph algorithms from React by using **`graphology`** for traversal, blast radius, degree, and Louvain clustering, rendered through a renderer adapter backed by **Sigma.js v3 (WebGL)** (with `@sigma/node-border` / `@sigma/node-piechart` for overlays and `d3-hierarchy` coordinates for Hierarchy Network layout). Code inspection uses **CodeMirror 6** in read-only mode, paired with **React 19, Vite, TanStack Router, TanStack Query, Tailwind CSS 4, shadcn/ui (Base UI), `react-resizable-panels`, `@tanstack/react-virtual`, and isolated Zustand stores**.

## Considered Options

- **`graphology` + Sigma.js v3 WebGL + CodeMirror 6 (chosen):** Delivers 60 FPS WebGL rendering on 5,000–20,000+ node repositories, uses standard graph algorithms instead of hand-rolled traversal, and supports virtualized scrolling, in-file search, and exact jump-to-line highlighting for semantic search and AI citations.
- **`react-force-graph-2d` (2D Canvas) + static `highlight.js`:** Faster initial custom canvas painting, but degrades above ~2,000 nodes and lacks native jump-to-line/virtualized file inspection.

## Consequences

- Frontend UI is designed **from scratch** (not copied from `gitSdm` v3), following the `gemini-frontend-design` skill and audited against `web-design-guidelines` across desktop and `390x844` mobile viewports.
- Shareable navigation state (`branch`, `layout`, `filters`, `file`, `line`) lives in type-safe TanStack Router URL search params; remote data lives in TanStack Query; only ephemeral UI/panel/graph interaction state lives in small feature-scoped Zustand stores (never a monolithic persisted `vizStore`).
- Automated Playwright regression tests must verify Reset, Fit View, filter + layout switching, and CodeMirror jump-to-line against the offline `mock/gitg` fixture.

## Amendment (2026-12-13): Sigma.js v4.1.0 adopted in place of v3

The G1 graph workspace shipped on **`sigma@4.1.0`** instead of the v3 line named above. v4 keeps the graphology/WebGL adapter shape but changes the rendering APIs the workspace now uses: native node dragging (`enableNodeDrag`), WebGL2 SDF labels with hover backdrops, edge extremities via `sigma/primitives` + `extremityArrow` from `sigma/rendering`, and `nodeReducer`/`edgeReducer` returning `NodeDisplayData`/`EdgeDisplayData`. References to "Sigma.js v3" above describe the original decision context; the implemented renderer is Sigma v4.1.0.
