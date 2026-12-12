# M5.5 Ask demo path

The five-question demo for the Burn The Chat buildathon video. It runs on the
deployed site against one completed **public** analysis, so no token and no
private data are involved.

## Before recording

1. Open `https://gitg.xyz` and analyze a public repository with several
   ecosystems — `honojs/hono` is a safe choice because it finishes quickly.
   Wait for the summary.
2. Confirm the summary shows the Ask bar under the counts. If the Ask bar is
   missing, the analysis was opened with a GitHub token; open it again without
   one. If the panel says Ask is unavailable, the server has no provider key;
   the four starter questions still answer from the cache.
3. Keep the privacy line in frame: the question and a short summary go to an AI
   provider.

## The five questions

| # | Ask | What it proves |
| --- | --- | --- |
| 1 | Tap **How are dependencies split by ecosystem?** | The breakdown chart reads the stored counts; only the title is model-written. |
| 2 | Tap **Which dependencies are shared by the most packages?** | Aggregation happens in the component, not the model. |
| 3 | Tap one dependency row in that table | "You tap and click, not just type": the row asks a new, independent question. |
| 4 | Tap **What went wrong during parsing?** | Diagnostic groups, or the explicit "no diagnostics" state — never an invented issue. |
| 5 | Type **Which packages exist?** and press Enter | The typed path, streaming answer and tappable package rows. |

The panel keeps every answer from this visit stacked in its feed, so one
continuous take shows the whole journey. Ask a question twice only to show the
cache answering instantly; otherwise the later answers are independent.

The count starter ("How many files were indexed?") is still available but is
not needed in the five-question take.

## After the take

- Say the scope: public analyses only; no git history or code quality yet.
- Say the source: every number and name is read from the stored Analysis; the
  model only chooses components (ADR 0009).
- If a question falls outside the components, show the Note and follow-up chips
  instead of an invented answer.

## Manual live Gateway smoke result

The suite and the demo runner never call the real Gateway. The maintainer runs
this once in their own shell, with the API running and `THESYS_API_KEY` set in
`.env` (the script never reads the key itself):

```sh
GITG_BASE_URL=http://localhost:3000 \
  bun scripts/smoke-ask.ts <analysisId> "Which dependencies are shared by the most packages?"
```

`<analysisId>` is copied from the address of a completed public analysis
(`/analyses/<analysisId>`). A healthy result is HTTP 200 and an `Answer program`
starting with `root = Stack(...)` on stdout; a `503` means the server has no
key, and a `429` means the quota is spent.

| Date | Commit | Question | Result |
| --- | --- | --- | --- |
| _pending_ | _pending_ | _pending_ | Not run in this environment: only the maintainer holds the key. Record the status code and first line of the program after running the command above. |
