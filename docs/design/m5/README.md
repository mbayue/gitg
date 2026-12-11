# M5 design reference

A throwaway clickable prototype of the M5 screens (entry, progress, summary, error states) in the animated "Shell" design, in dark and light themes. It is a design reference only: it is a single HTML file that loads React, Babel and Motion from CDNs and fakes the API. The real app is built with the stack in `AGENTS.md`.

- `prototype.html`: open it in a browser (serve it with any static server; it needs internet for fonts and CDN scripts). The bar at the bottom picks the outcome of the next analysis (success, cached, truncated, private, not found, rate limited, failed, connection drops).
- `screens/`: screenshots of the main states at 1440x900 and 390x844.

What to copy: layout, copy text, states, the sky (ordered dither, about 20 fps, stars only in dark, sun or moon lifted by progress), the theme palettes, the motion (entrance stagger, count-up) and the interaction rules. What not to copy: the CDN loading, the fake data, the in-browser JSX, and any shortcut a production build would not take.

Design rules the prototype follows: `gemini-frontend-design` (google-gemini/demolab, `skills/gemini-frontend-design/SKILL.md`), the Web Interface Guidelines, and the antislop UI rules. Research notes: `docs/research/m5-frontend-contracts.md`.

Where the real app differs from the prototype on purpose:
- The prototype lists six stages. The server only reports fetching, parsing and graph building (plus queued, started and completed), so the real progress list shows those three work stages and a status line for queued and starting. No stage is shown that the server never signals.
- The prototype's package table has a Files column. The stored analysis carries no per-package file count, so the real table shows the package ecosystem instead.
