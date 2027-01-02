# Bloom: the design of gitg

How gitg looks and speaks, for anyone who adds or changes a screen. Why the picture is a canvas is in [ADR 0013](../adr/0013-canvas-flowers-for-the-graph.md), and words such as `Graph` are in the [glossary](../../GLOSSARY.md). Where this page and the code differ, the code is right and this page needs an update.

## The idea

A `Repository` is a flower and a file is a petal. The flower is the only loud thing on the screen. Everything around it is one flat colour, one ink and plain words, so the petals keep the attention.

Nothing in the picture is decoration. What you see stands for something in the code:

| In the picture | In the `Repository` |
| --- | --- |
| Petal | A file with imports. Longer means more lines, up to 2,400. |
| Seed in the middle | A file without imports |
| Thread through the middle | An import |
| Flower in a garden | A folder, package or community, when over 420 files with imports would share one flower |
| Petal on the ground | A removed file |
| Faded petal | Not part of what is being looked at now |

The same `Graph` always gives the same picture.

## Colours

All of them are `--bloom-*` tokens in `src/styles/tokens.css`. Components never use a raw colour.

| Token | Day | Night | For |
| --- | --- | --- | --- |
| `--bloom-bg` | `#ffc9dc` | `#07261d` | The whole background |
| `--bloom-ink` | `#4a0a2a` | `#ffe6ee` | Text, lines, filled buttons |
| `--bloom-pop` | `#ff4b1f` | `#ff6a3d` | The one main action of a screen, progress, and marks in code |
| `--bloom-sheet` | `#fff2f6` | `#0d3529` | Paper to read on: code and the file tree |
| `--bloom-seed` | `#7a1444` | `#ffc63d` | Seeds |
| `--bloom-in` | `#d1190f` | `#ffd24a` | Threads of files that import this one |
| `--bloom-out` | `#4422c4` | `#8fd0ff` | Threads of files that this one imports |

- **Night is its own palette:** dark green with pale pink ink, not the day colours turned around.
- **Petal colours** are in `src/modules/bloom/lib/palette.ts`. They run from a deep base to a light tip. The petals of folders and file types look the same by day and by night. Those for complexity and for commits change, because they stand on different paper. One flat colour for a petal, as in a list or a legend, is the base by day and the tip by night.
- **Colour never speaks alone.** An edited petal also has a line on it, a moved one has dots and a removed one is tilted. A legend under the flower names the colours when they stand for something other than folders.
- Text needs a contrast of at least 4.5 to 1. Ink has 10.7 by day and 13.7 by night.

## Type

- **Caprasimo** for names: gitg, the `Repository`, the open file, the title of a screen. Never for text or numbers.
- **Figtree** for everything else.
- **Red Hat Mono** for code and commits.

There are six sizes, set on `.bloom` in `src/styles/bloom.css`. Use one of them, don't add a seventh.

| Token | Size | For |
| --- | --- | --- |
| `--type-fine` | 14px | Code, and the smallest notes |
| `--type-note` | 15px | Values and remarks beside something else |
| `--type-body` | 17px | Text, and every field on a phone, so that iOS does not zoom in |
| `--type-lead` | 20px | The one sentence that says the most |
| `--type-name` | 28px | Names on small screens and above code |
| `--type-title` | 34px | Titles |

On wide windows the largest titles grow with the window. Labels on the canvas are 13 to 17px and are set in `stage.ts`.

## Layout

- **Wide:** words on the left in a panel of 340 to 440px (wider for a file, Ask and Summary), the flower on the right in all the room that is left.
- **Phones and small windows:** the flower on top, the words below. The query is `COMPACT_QUERY` in `src/app/bloom-frame.tsx`, and `bloom.css` has to use the same one.
- **A phone on its side** keeps words and flower next to each other.
- **Under the name of the `Repository`** comes what matters most now. In a comparison that is the title of the pull request and how many files changed, then the two commits.
- **Names in the picture** stand beside petals, not on top of them. A folder without room is shortened from its start, such as "…/analyses", and a name that still has no room is left out.
- What changes the picture stands under the picture: the two menus, then the legend.
- No cards, boxes or shadows to group things. Space and a heading do that. Only code and the file tree lie on a sheet.

## Parts

- **Main button:** orange, fully round, one on a screen at most.
- **Other buttons:** fully round, filled with ink, or with an outline of 2px.
- **Words you can press** always have a line under them. Nothing else has one, apart from the current view in the top menu. The top menu, tabs and list rows show what they are by their place.
- **Fields** are fully round with an outline of 2px.
- **Menus** open a list of gitg's own, never the browser's: an outline of 2px like the field it belongs to, rows of 44px, and what is chosen in a dark pill. They are the `Select` of Base UI, so they also work with the keyboard and a screen reader.
- **List rows** start with a small petal in the colour that the file has in the picture, or a round seed. Then come the name and one value on the right.
- **The open file** has its name in a dark pill in the picture. Its row in the file tree is just as dark.
- Buttons and words you can press are at least 44px high, except links inside a sentence. Fields beside code are 36 to 40px, and the file tree is tighter where a mouse is used.

## Motion

- A flower grows once, in 1.3 seconds. Going into a flower takes 0.76 seconds. Garden flowers sway a little.
- Motion shows where something comes from or how far it reaches. Panels and text do not animate.
- With reduced motion everything is in its final place at once.

## Words

- Plain sentences. Say facts in a sentence, not in a grid of large numbers: "634 files in 2 packages, tied together by 1,208 imports."
- An action keeps one name from the button to the result: "Analyze", "Analyzing", "Recently analyzed".
- Join facts with commas, not with dots or dashes.
- Flower words belong to the picture. Buttons use the words of GitHub: file, folder, commit, compare.
- A message says what happened and what to do next. Its flower has the same mood: closed, wilted, faded.
- Say when a number is only part of the truth: "as far as the 48 files checked show". Leave a number out where there is no room to say so.
- People are named where their work is, such as beside a commit. Say how many took part, but never rank them.

## For everyone

- A canvas says nothing to a screen reader, so everything a petal does also works from a list, a button or the find box.
- Whatever has the keyboard's focus shows it with an outline in ink.
- What is open, lit or coloured is in the address, so a link shows the same picture. A question to Ask and a token are never in it.

## Before a change is done

Look at it by day and by night, at 1440x900, 390x844 and 360x640, and on a phone on its side. Use the keyboard once from start to end, and turn on reduced motion once.
