# Draw the Graph as flowers on a 2D canvas

Status: accepted

gitg draws a `Repository` as a flower, with one petal for each file (Bloom, #87). A picture of a few hundred petals that keep their place does not need a force layout or WebGL, so we draw it ourselves with **Canvas 2D** and stop using Sigma.js once Bloom covers what today's graph does. This supersedes the renderer half of [ADR 0006](./0006-sigma-graphology-renderer-adapter.md). Its other decisions stand: CodeMirror 6 for reading code, shareable state in the address, small Zustand stores for the rest.

## What keeps it quick

- One flower holds at most 420 connected files. A `Repository`, or a folder, with more than that opens as a garden with one flower for each folder, and a flat folder that is too big is split in alphabetical order.
- Garden flowers are drawn once and the picture is reused. Only the flower a person is inside is drawn on every frame.
- The layout is pure code with no DOM. The same `Graph` always gives the same garden, so there is nothing to settle and links reopen the same picture.

With facebook/react (7,353 files) the prototype spent about 0.7 ms of script on a typical frame, on a machine without a graphics card. Drawing all petals on every frame ran at 3 frames per second.

## Considered options

- **Canvas 2D, own layout (chosen):** exact control over petal shapes, no layout step to wait for, and it works where WebGL is not available.
- **Sigma.js with custom node programs:** keeps the dependency, but every petal shape becomes a shader, and its camera and force layout would go unused.
- **SVG or DOM petals:** each petal would be reachable by assistive technology, but thousands of nodes are too slow to animate.

## Consequences

- A canvas says nothing to a screen reader and cannot be reached with a keyboard. Everything a petal does must also be possible from a list, a button or the find box.
- Hit testing, labels and motion are our code, covered by tests through the module's entry points.
- Bloom is the site for everyone (#97). Until the code of the design before it is removed, `?bloom=off` brings that design back for one browser and `?bloom=on` leaves it again. Its graph is only downloaded when it is asked for; its small screens stay in the first download, as a fallback for when Bloom's cannot be downloaded.
