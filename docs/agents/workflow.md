# Milestone Delivery Workflow

Standard end-to-end flow for every roadmap milestone (`M1–M10`). Follow this sequence in order so every session maintains the same design rigor, module depth, security posture, and verification bar.

## 1. Design, Research & Spec *(one unbroken context window)*

Do not `/compact` or `/clear` until after `/to-tickets` so grilling, research, spec, and ticket slicing share the same primary context.

1. **Check `gitSdm` parity (read-only):** When a milestone replaces a `gitSdm` v3 capability, inspect the sibling `gitSdm` v3 checkout strictly read-only to identify parity requirements, quirks, and architectural upgrades.
2. **Grill with docs (`/grill-with-docs`):** Run `grilling` + `domain-modeling` in rounds until the design frontier is empty. Update `GLOSSARY.md` inline as terms crystallize; create an ADR in `docs/adr/` only when a decision is hard to reverse, surprising without context, and a real trade-off.
   - Apply **`codebase-design`** vocabulary (`Module`, `Interface`, `Depth`, `Seam`, `Adapter`) to keep feature modules deep behind small root entry points.
   - Apply **`security-audit`** *(guidance mode)* whenever a slice touches untrusted input, tokens, isolation boundaries, or external calls.
3. **Primary-source research (`/research`):** Whenever the design depends on non-obvious SDK, runtime, or external API behavior (streaming, plugins, parsers, drivers), verify against primary sources (official source/docs or local `bun -e` probes) and save cited notes to `docs/research/<milestone>-<topic>.md`.
4. **Publish spec (`/to-spec`):** Confirm the pre-agreed public test seams with the user, then publish one GitHub Spec issue labelled `ready-for-agent` (no file paths or code snippets; embed `codebase-design`, `security-audit`, and `tdd` invariants; comment any post-spec research findings onto the issue).
5. **Slice tickets (`/to-tickets`):** Propose vertical tracer-bullet slices with minimal blocking edges, get user approval, then publish as native GitHub sub-issues of the Spec with native `blocked_by` edges (and `ready-for-agent`). Install shared milestone dependencies in the root slice so parallel workers never collide on `package.json` / `bun.lock`. When tickets fan out from a root slice, the root slice also lands the extension points they share (one registry entry per variant, shared helpers and types, one cap-and-diagnostic helper), so fan-out slices only add files.

**Done when:** Spec issue and all sub-issues are live on `mbayue/gitg` with native parent and `blocked_by` links.

## 2. Implementation (`/implement-spec` via Orca)

1. Create integration branch `feat/m<N>-<slug>` from `main` (commit any prep docs/configs onto it first).
2. Work the ready ticket frontier in parallel child worktrees using Orca (`orca worktree create` followed by `orca orchestration worker-start`); see **Orca workers** under `## Local Environment Gotchas` for exact agent flags, Token Harbor models, and the OpenCode Chat / Codex fallback.
3. Brief workers via sparse context pointers (Spec issue, ticket issue, `docs/research/...`, `server/modules/README.md`). Every worker drives **`/tdd`** (red → green through public entry points) and passes `bun run check` (`lint`, `lint:boundaries`, `lint:patterns`, `typecheck`, `test`). Every brief also tells the worker to:
   - merge the latest integration branch right before its final `bun run check`;
   - rerun a flaky DB test file alone rather than wait for the shared `gitg_test` to go quiet;
   - report its exact branch name and end with `worker_done`.
4. Before merging a worker branch, verify each acceptance criterion of its ticket with a read-only probe through the public entry point (your own inputs, not the worker's test names); worker reports and a green `bun run check` have overstated coverage before. Then run these one at a time, never in a parallel batch:
   1. Read the branch name from the worktree (`git -C <worktree> branch --show-current`); workers sometimes create their own branch name.
   2. Merge that branch into the integration branch and confirm the merge commit exists (`git log -1`).
   3. Release the worker (`orca orchestration worker-release`), remove the merged child worktree (`orca worktree rm ... --delete-branch`), and dispatch the newly unblocked frontier.
5. Run any milestone-specific manual smoke checks (e.g., live public repo ingestion, visual verification) before opening the PR for final review.

**Done when:** Every sub-issue is merged on the integration branch, child worktrees are cleaned up, and `bun run check` passes.

## 3. Review, PR, Retro & Merge

1. **Two-axis review (`/code-review`):** Run parallel Standards (`CODING_STANDARDS.md` + Fowler smell baseline + `security-audit` guidance mode) and Spec (against the GitHub Spec issue) subagents on `main...HEAD`, then fix all findings. For a diff over about 3,000 lines, give each Standards subagent one module or folder with no word cap, asking for every finding as one line, so findings are not dropped to fit a summary.
2. **Pull Request (`/pr`):** Ask for explicit, standalone user permission before running `git push`; once approved, push the branch and open/ready the PR closing the Spec and all sub-issues with summary visual, before/after evidence, and merge-danger call.
3. **Wait for automated gates & verify every finding:** Wait for GitHub Actions CI, Cubic review, and Semgrep scan to complete. Never blindly trust or apply Cubic / automated PR review suggestions: verify each comment first against actual code and runtime behavior (directly or via a read-only verification subagent), then hand fixing subagents only the comment ids that have a verdict, fix confirmed issues, reply with evidence and resolve false positives (a "Fixed" reply needs a test or probe through the code path the comment names, not only the nearest one), then re-verify green checks. For package API or bundle-size suggestions, check the installed version's actual exports and run the build before changing imports; reviewers often cite outdated entrypoints. Read Cubic's top-level inline comments compactly, without its long `<details>` blocks: `gh api repos/mbayue/gitg/pulls/<n>/comments --paginate --jq '.[] | select(.in_reply_to_id == null) | "---- id=\(.id) \(.path):\(.line // .original_line)\n" + (.body | split("<details>")[0])'`. Cubic does not re-review after a push. With the user's go-ahead, re-trigger it by commenting `gh pr comment <n> --repo mbayue/gitg --body '@cubic-dev-ai review'`; the free plan has a monthly review limit, so ask first and stop after one re-review round. Resolve each thread answered as not-changed once its evidence reply is posted.
4. **Retrospective (`/retro`):** Run `/retro` in the same session before clearing to turn mechanical mistakes into automated checks and judgement calls into `CODING_STANDARDS.md` updates.
5. **Merge & sync:** Ask for explicit, standalone user permission before running `gh pr merge` (never bundle merge into a retro or edit approval). Once approved, squash-merge into `main` and verify clean local `main` synced with `origin/main`.

## Specialist Skills by Phase

- **Backend & ingestion/engine slices (`M2–M4`, `M7–M9`):** `codebase-design`, `security-audit` *(guidance mode)*, `tdd`, `research`.
- **Frontend slices (`M5–M6`, `M7–M9` UI):** `gemini-frontend-design` (from scratch; never copy `gitSdm` v3 screens) + `web-design-guidelines` + desktop & `390x844` mobile visual verification.
- **Packaging (`M10`):** `multi-stage-dockerfile`.

## Local Environment Gotchas

- **Heavy test runs off the laptop:** The full Playwright suite (`bun run test:e2e`, about 250 tests with software WebGL) saturates the user's laptop. Locally, run unit tests, `bun run check`, and any new or edited regression spec directly (`bun run build && bunx playwright test <file>`) to prove red → green across its configured projects; when an edit fans out across many E2E files, run the full suite on CI (push and read the Playwright job) or off-laptop with `bun scripts/orca-vm/sandcovery-verify.ts` (or `bun scripts/orca-vm/luxor-verify.ts`) after committing.
- **Test Postgres port:** Set `POSTGRES_PORT=5433` and update both `DATABASE_URL` and `TEST_DATABASE_URL` to use host port `5433` (`TEST_DATABASE_URL="postgresql://gitg:gitg@localhost:5433/gitg_test"`). Leave the unrelated `nemovault-pgvector-1` container on `5432` untouched; code defaults stay `5432` for CI.
- **Test Postgres container:** Before dispatching workers that run DB tests, check the daemon and container with `docker info` and `$env:POSTGRES_PORT="5433"; docker compose ps` from the main checkout. Docker on this PC is Rancher Desktop (scoop, moby engine), and the agent may start it non-blockingly by resolving the Scoop `current` target: `$rd = (Get-Item "$env:USERPROFILE\scoop\apps\rancher-desktop\current").Target; Start-Process "$rd\resources\resources\win32\bin\rdctl.exe" -ArgumentList 'start','--container-engine.name','moby'` inside an `IsDaemon: true` shell that waits on `Rancher Desktop` (`Get-Process 'Rancher Desktop' | Wait-Process`, since synchronous `& rdctl.exe start` can keep stdout attached and hang until timeout, while a non-daemon shell exits and kills child processes via its Windows Job Object), then poll `docker info` from a normal shell (the `current\` junction fails to resolve directly). If `docker info` still fails after a few minutes, Rancher has hung: run `rdctl.exe shutdown` from `$rd`, stop any leftover `Rancher Desktop` processes, then `start` again. Run `docker compose` for gitg only from the main checkout. A container created from a child worktree mounts that worktree's `init.sql` and fails to start ("not a directory") once the worktree is removed; fix with `$env:POSTGRES_PORT="5433"; docker compose up -d --force-recreate --wait postgres` from the main checkout (data lives in the named volume and survives).
- **Long-lived local servers on Windows:** Launch background servers with `IsDaemon: true` rather than detached `Start-Process` inside a non-daemon shell, because Windows Job Objects kill child processes when a non-daemon shell exits.
- **Orca workers:**
  1. **Pick the agent.** Use the agent the user last named for this work. Otherwise use terminal workers with `--agent opencode` (or `opencode2`): `--model tokenharbor/deepseek-v4.1-flash-1017` by default, `--model tokenharbor/claude-haiku-5.5` for harder tickets. Create the child worktree first; `worker-start` needs an existing worktree to accept `--model`. OpenCode takes no `--effort`; pass `--effort` with `--model` for agents that accept it. Token Harbor quota resets at 3 pm local time; when it is exhausted, a worker stops with an "allowance … used up" error, so read `orca orchestration worker-read --dispatch <id>` before nudging it.
  2. **Qoder:** `--agent qoder` with no `--model` (it runs its own Auto model). Orca keeps no transcript for it, so check its branch and the `worker_done` report.
  3. **OpenCode Chat fallback:** `orca worktree create --name <name> --base-branch <ref> --branch <branch> --json`, then `orca agent launch --agent opencode --worktree path:<worktree> --surface chat --model nexus-fireworks/auto --prompt "<brief>"`. Chat agents have no `worker_done`; watch them with `orca agent list --json` and `orca agent read <orcaSessionId>`, and reply with `orca agent send <orcaSessionId> "<text>"` (bare session id, no `structured-agent-session-` prefix). OpenCode can reject the first prompt (the error shows only in the Orca UI); if the first turn ends `done` with no output, resend the full brief, never a short nudge. Secondary fallback: `--agent codex --model nexus/auto`.
  4. **Workers that end without `worker_done`:** check `git status` and `git log <integration-branch>..HEAD` in the worktree, then send what remains.
- **Parallel Orca launches on Windows:** Issue parallel tool calls rather than PowerShell `Start-Process -ArgumentList` (which splits spaces inside quoted arguments).
- **Windows PowerShell:** Write multi-line `gh` bodies to a file and pass `--body-file` instead of bash heredocs.
