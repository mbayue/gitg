# Graphology, Sigma.js v3 WebGL renderer adapter, and CodeMirror 6 inspector

Status: accepted

We decouple graph algorithms from React by using **`graphology`** for traversal, blast radius, degree, and Louvain clustering, rendered through a renderer adapter backed by **Sigma.js v3 (WebGL)** (with `@sigma/node-border` / `@sigma/node-piechart` for overlays and `d3-hierarchy` coordinates for Hierarchy Network layout). Code inspection uses **CodeMirror 6** in read-only mode, paired with **React 19, Vite, TanStack Router, TanStack Query, Tailwind CSS 4, shadcn/ui (Base UI), `react-resizable-panels`, `@tanstack/react-virtual`, and isolated Zustand stores**.

## Considered Options

- **`graphology` + Sigma.js v3 WebGL + CodeMirror 6 (chosen):** Delivers 60 FPS WebGL rendering on 5,000–20,000+ node repositories, uses standard graph algorithms instead of hand-rolled traversal, and supports virtualized scrolling, in-file search, and exact jump-to-line highlighting for semantic search and AI citations.
- **`react-force-graph-2d` (2D Canvas) + static `highlight.js`:** Faster initial custom canvas painting, but degrades above ~2,000 nodes and lacks native jump-to-line/virtualized file inspection.

## Consequences

- Frontend UI is designed **from scratch** (not copied from `gitSdm` v3), following the `gemini-frontend-design` skill and audited against `web-design-guidelines` across desktop and `390x844` mobile viewports.
- Shareable navigation state (`branch`, `layout`, `filters`, `file`, `line`) lives in type-safe TanStack Router URL search params; remote data lives in TanStack Query; only ephemeral UI/panel/graph interaction state lives in small feature-scoped Zustand stores (never a monolithic persisted `vizStore`).
- Automated Playwright regression tests must verify Reset, Fit View, filter + layout switching, and CodeMirror jump-to-line against the offline `mock/gitg` fixture.
