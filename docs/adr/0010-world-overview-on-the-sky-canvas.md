# The package and folder overview is a dithered World, not a Sigma graph

Status: superseded (restores ADR 0006). The sky and the Sigma.js graph are gone too, see [ADR 0013](./0013-canvas-flowers-for-the-graph.md).

M5.5 stages every `Answer` on a `World`: at most 12 `Islands` and their `Bridges`, drawn on the existing 6px Bayer-dithered sky canvas and served as a small deterministic projection of the graph snapshot (`GET /api/v1/analyses/:id/world`). Sigma.js stays the renderer for the file-level graph in M6; the `World` is the overview above it, not a second file graph.

## Considered Options

- **Dithered canvas World over a server-side projection (chosen):** matches gitg's look, reads clearly in a one-minute demo, and keeps the browser download to a few KB because the projection (level rule, caps, diagnostics per `Island`) runs once in the pure graph engine.
- **Sigma.js for the overview too:** one renderer, but a WebGL node-link view of up to 12 nodes looks like every other graph tool and drops the art direction the buildathon entry depends on.
- **Draw the World from the full snapshot in the browser:** no new route, but the snapshot is about 740 KB for `colinhacks/zod` and up to 15,000 nodes, and the existing graph route resolves the live branch head and 404s once it moves.

## Consequences

- M6 builds the file-level Sigma explorer as planned; double-clicking an `Island` is its natural entry point.
- M7's overlays (churn, complexity, blast radius) stay on the Sigma file graph; whether the `World` shows them too is decided then.
- The `World` level rule is part of the deterministic analysis output: changing it changes what every `Answer` shows, so it is tested as a pure function.

## Superseded

User testing showed the 12-island pixel-art abstraction hid the real multi-file structure of repositories. M5.5+M6a retires the dithered `World` overview and pairs OpenUI `Answer` programs (`Stage direction`s) directly with the interactive Sigma.js v3 WebGL `Graph` `Workspace` (restoring ADR 0006 in full), while keeping the dithered sky on the entry and analysis progress screens.
