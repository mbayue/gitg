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
5. **Slice tickets (`/to-tickets`):** Propose vertical tracer-bullet slices with minimal blocking edges, get user approval, then publish as native GitHub sub-issues of the Spec with native `blocked_by` edges (and `ready-for-agent`). Install shared milestone dependencies in the root slice so parallel workers never collide on `package.json` / `bun.lock`.

**Done when:** Spec issue and all sub-issues are live on `mbayue/gitg` with native parent and `blocked_by` links.

## 2. Implementation (`/implement-spec` via Orca)

1. Create integration branch `feat/m<N>-<slug>` from `main` (commit any prep docs/configs onto it first).
2. Work the ready ticket frontier in parallel child worktrees using Orca with `--agent opencode` (or `--agent opencode2`) in terminal mode and Token Harbor models: use `--model tokenharbor/deepseek-v4.1-flash-1017` by default for standard tickets, or `--model tokenharbor/claude-haiku-5.5` for complex or higher-attention tasks (create the child worktree first with `orca worktree create ...`, then launch `orca orchestration worker-start --worktree <selector> --agent opencode --model <id>`; omit `--effort`, which is unsupported on OpenCode). Note: `orca orchestration worker-start` has no `--surface` flag and follows Orca's `Chat | CLI` setting; if OpenCode Token Harbor quota is exhausted, switch immediately from then on to **OpenCode Chat** in a child worktree via `orca worktree create --name <name> --base-branch <ref> --agent opencode --surface chat --model nexus-fireworks/auto --prompt "..."` (monitored with `orca agent read` / `orca agent wait`, or switch Orca's `Chat | CLI` setting to Chat for `worker-start`), with `--agent codex --model nexus/auto` as secondary fallback.
3. Brief workers via sparse context pointers (Spec issue, ticket issue, `docs/research/...`, `server/modules/README.md`). Every worker drives **`/tdd`** (red → green through public entry points) and passes `bun run check` (`lint`, `lint:boundaries`, `typecheck`, `test`).
4. Merge each settled worker branch into the integration branch, release the worker (`orca orchestration worker-release`), remove merged child worktrees (`orca worktree rm ... --delete-branch`), and dispatch the newly unblocked frontier.
5. Run any milestone-specific manual smoke checks (e.g., live public repo ingestion, visual verification) before opening the PR for final review.

**Done when:** Every sub-issue is merged on the integration branch, child worktrees are cleaned up, and `bun run check` passes.

## 3. Review, PR, Retro & Merge

1. **Two-axis review (`/code-review`):** Run parallel Standards (`CODING_STANDARDS.md` + Fowler smell baseline + `security-audit` guidance mode) and Spec (against the GitHub Spec issue) subagents on `main...HEAD`, then fix all findings.
2. **Pull Request (`/pr`):** Open/ready the PR closing the Spec and all sub-issues with summary visual, before/after evidence, and merge-danger call.
3. **Wait for automated gates & verify every finding:** Wait for GitHub Actions CI, Cubic review, and Semgrep scan to complete. Never blindly trust or apply Cubic / automated PR review suggestions: verify each comment first against actual code and runtime behavior (directly or via a read-only verification subagent), fix confirmed issues, reply with evidence and resolve false positives, then re-verify green checks.
4. **Retrospective (`/retro`):** Run `/retro` in the same session before clearing to turn mechanical mistakes into automated checks and judgement calls into `CODING_STANDARDS.md` updates.
5. **Merge & sync:** Squash-merge into `main`, verify clean local `main` synced with `origin/main`.

## Specialist Skills by Phase

- **Backend & ingestion/engine slices (`M2–M4`, `M7–M9`):** `codebase-design`, `security-audit` *(guidance mode)*, `tdd`, `research`.
- **Frontend slices (`M5–M6`, `M7–M9` UI):** `gemini-frontend-design` (from scratch; never copy `gitSdm` v3 screens) + `web-design-guidelines` + desktop & `390x844` mobile visual verification.
- **Packaging (`M10`):** `multi-stage-dockerfile`.

## Local Environment Gotchas

- **Test Postgres port:** Set `POSTGRES_PORT=5433` and update both `DATABASE_URL` and `TEST_DATABASE_URL` to use host port `5433` (`TEST_DATABASE_URL="postgresql://gitg:gitg@localhost:5433/gitg_test"`). Leave the unrelated `nemovault-pgvector-1` container on `5432` untouched; code defaults stay `5432` for CI.
- **Orca workers:** Keep child sessions in terminal mode with `--agent opencode` (or `--agent opencode2`, omitting `--effort`): use `--model tokenharbor/deepseek-v4.1-flash-1017` by default and `--model tokenharbor/claude-haiku-5.5` when a task needs more attention (create the child worktree before passing `--model` to `orca orchestration worker-start`). Note that `orca orchestration worker-start` has no `--surface` flag (it follows Orca's `Chat | CLI` setting); when Token Harbor quota is exhausted, spawn **OpenCode Chat** directly in a child worktree via `orca worktree create --name <name> --base-branch <ref> --agent opencode --surface chat --model nexus-fireworks/auto --prompt "..."` (monitor with `orca agent read` / `orca agent wait`), with `--agent codex --model nexus/auto` as secondary fallback.
- **Parallel Orca launches on Windows:** Issue parallel tool calls rather than PowerShell `Start-Process -ArgumentList` (which splits spaces inside quoted arguments).
- **Windows PowerShell:** Write multi-line `gh` bodies to a file and pass `--body-file` instead of bash heredocs.
