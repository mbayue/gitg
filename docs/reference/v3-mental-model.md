# gitSdm Mental Model

> **Archived.** This describes `gitSdm` v3, the app before gitg. The files it describes are not the ones in this repository. For gitg, start with [AGENTS.md](../../AGENTS.md), [GLOSSARY.md](../../GLOSSARY.md) and [docs/adr/](../adr/).

A map for returning to this codebase after time away. Read this before touching code. It explains the shape of the system, not every implementation detail.

---

## The one sentence

gitSdm fetches a GitHub repository once, turns it into a single **`RepoAnalysis`** fact sheet, projects that into a **`GraphData`** view, and lets the UI explore the graph while AI and search endpoints reuse the same analysis behind the scenes.

If you remember only one thing: **there is one analysis object per repo-at-a-commit, and everything else is a view of it or an action on it.**

---

## The three nouns

| Noun | Meaning | Lives in |
| --- | --- | --- |
| **RepoAnalysis** | The fact sheet for a repo at one commit: meta, tree, dependencies, graph, contributors, timeline, important files, health | `src/types/domain.ts:185`, produced by `server/services/analyze-repo.ts` |
| **GraphData** | A projection of the analysis for rendering: `nodes`, `edges`, `layout` | `src/types/domain.ts:49`, produced by `server/graph/graph-builder.ts` |
| **Workspace state** | What the user is looking at right now: selected node, open panels, tab, branch, theme, filters | `src/stores/vizStore.ts` |

Do not confuse them. **RepoAnalysis is server data. Workspace state is UI state. GraphData is derived.**

---

## The spine

```
GitHub REST API
      │  Octokit
      ▼
server/github/fetch-tree.ts        blob list, file contents, branches, tags,
      │                            contributors, timeline, churn
      ▼
server/parser/*                    manifests, dependencies, imports,
      │                            file classes, complexity
      ▼
server/graph/graph-builder.ts      nodes + edges + caps
      │
      ▼
RepoAnalysis  ──────────────►  LRU cache (server, per process)
      │
      │  JSON over /api/repo/analyze
      ▼
React Query  ──────────────►  useVizDiff (optional compare branch)
      │
      ▼
filter + buildForceGraphData
      │
      ▼
ForceGraph2D canvas  ◄──────►  vizStore (selection, filters, panels)
```

Every feature is somewhere on this line:

- **Graph view** reads `GraphData`.
- **Architecture view** sends `RepoAnalysis` context to the AI.
- **Search** indexes file contents separately and stores chunks + embeddings.
- **File inspector** calls `/api/repo/file` directly, keyed by branch + path.
- **Contributors / commits** read `analysis.contributors` and `analysis.timeline`, or GitHub endpoints directly.

---

## The five data contracts

Learn these five shapes and the code stops feeling random.

### 1. GitHub tree item

```ts
{ path: string, type: 'blob' | 'tree', sha: string, size?: number }
```

Produced by `fetchFlatTree` (`server/github/fetch-tree.ts`). Everything downstream assumes `path` is repo-relative and `sha` identifies content.

### 2. RepoAnalysis

```ts
{
  meta: RepoMeta,
  tree: TreeNode[],
  treeTruncated: boolean,
  dependencies: Dependency[],
  workspacePackages?: WorkspacePackage[],
  dependencyHealth?: DependencyHealthReport,
  graph: GraphData,
  contributors: Contributor[],
  timeline: TimelineWeek[],
  importantFiles: string[],
  totalFiles?: number,
  totalCommits?: number,
}
```

Defined at `src/types/domain.ts:185`. This is the only object the frontend needs to render the whole workspace.

### 3. GraphData

```ts
{
  nodes: GraphNode[],   // id, type, position, data { label, path, churnScore, complexityScore, ... }
  edges: GraphEdge[],   // source, target, type: 'contains' | 'depends_on' | 'imports'
  layout: 'dagre' | 'force',
}
```

Defined at `src/types/domain.ts:4-53`. Node IDs are usually prefixed (`file:src/foo.ts`, `folder:src`, `package:npm:react`) and the `data.path` is the repo path. Treat IDs as opaque.

### 4. Search index

A chunk is `{ filePath, startLine, endLine, content, language, repoKey, commitSha }` plus an embedding. Stored in a module-global `Map` in `server/search/vector-store.ts`. Query returns `{ chunk, score }[]` (`src/types/api.ts:90`).

### 5. AI task

Every AI feature is the same contract: a task name, a prompt built from analysis, a JSON-or-text response, and a cache key of `task + owner + repo + sha + params + provider:model:keyHash`.

Request/response types live in `src/types/api.ts:1-72`. All tasks call `analyzeRepository` first, then `executeAiTask` (`server/ai/service.ts`).

---

## The request path

Three hosts, one router.

```
Vercel function   api/**/*.ts ─┐
Vite dev plugin   dev-api.ts  ─┼─► handleNodeRequest ─► handleApiRequest
Bun.serve         prod-server ─┘        (server/api-router.ts)
                                             │
                     ┌───────────────────────┼───────────────────────┐
                     ▼                       ▼                       ▼
                global routes           repo routes             ai + search
          trending / config / clear   /api/repo/*               /api/ai/*, /api/search*
```

- Route modules return `Response | null`; `handleApiRequest` tries them in order.
- User keys arrive as `x-gemini-api-key` and `x-github-token` headers.
- `RequestContext.octokit` is injected, not global.
- Every response passes through `addSecurityHeaders`.

**To add an endpoint**, touch five places:
1. `server/router/schemas.ts` (Zod)
2. the relevant `server/router/*-routes.ts`
3. `api/...` wrapper (if Vercel must serve it)
4. `src/lib/apiClient.ts`
5. a React Query hook or mutation

---

## The two-state model

This is the rule that keeps the frontend understandable.

| State | Owner | Examples |
| --- | --- | --- |
| **Server data** | TanStack Query | `['analyze-repo', owner, repo, branch]`, `['file', ...]`, `['branches', ...]`, `['trending']`, AI mutations |
| **UI state** | Zustand `vizStore` | `activeView`, `workspaceMode`, `sidebarTab`, `selectedNodeId`, filters, theme, branch selection |
| **Ephemeral caches** | module-level `Map` (known debt) | AI answers, search results, ask answers |

Rules of thumb:

- If it comes from the server, it belongs in React Query.
- If it describes "what is open / selected / filtered", it belongs in Zustand.
- Never copy server data into Zustand except identifiers (node ID, file path).
- The module-level `Map` caches are a second source of truth. If you touch AI or search, expect staleness bugs.

---

## Feature to file map

| Feature | Frontend | Backend |
| --- | --- | --- |
| Repo analysis | `src/hooks/useAnalyzeRepo.ts`, `src/pages/VizPage.tsx` | `server/services/analyze-repo.ts` |
| Tree fetching | client only | `server/github/fetch-tree.ts` |
| Dependency parsing | none | `server/parser/dependency-analyzer.ts`, `manifest-parsers/` |
| Import edges | none | `server/parser/import-resolver.ts` |
| Graph construction | `src/features/graph/force/buildForceGraphData.ts` | `server/graph/graph-builder.ts` |
| Force canvas | `src/features/graph/canvas/ForceGraphCanvas.tsx`, `force/forcePainter.ts`, `force/useD3Physics.ts` | none |
| Filtering | `src/features/graph/canvas/helpers/filters.ts` | none |
| Diff / compare | `src/hooks/useVizDiff.ts` | none |
| Churn overlay | `src/features/graph/force/forceGraphUtils.ts` (painting) | `server/services/churn-service.ts` |
| Complexity overlay | same painting layer | `server/parser/complexity-analyzer.ts` |
| Dependency health | `src/components/viz/DependencyHealthTab.tsx` | `server/services/dependency-health.ts`, `npm-registry.ts` |
| AI sidebar | `src/components/viz/AISidebar.tsx`, `ai-sidebar/` | `server/ai/*`, `server/router/ai-routes.ts` |
| Architecture / Mermaid | `src/components/viz/ArchitectureView.tsx`, `architecture/` | `server/ai/tasks/diagram.ts` |
| Learning path | `src/components/viz/LearningPathTab.tsx` | `server/ai/tasks/playground.ts` |
| Semantic search | `src/features/search/*`, `src/pages/SearchPage.tsx` | `server/search/*`, `server/router/search-routes.ts` |
| File explorer / inspector | `src/components/explorer/*` | `server/services/get-file.ts` |
| Contributors / commits | `src/components/contributors/*`, `timeline/*` | `server/github/fetch-tree.ts` |
| Settings / credentials | `src/components/viz/SettingsPopover.tsx` | `server/config/app-config.ts`, header parsing |
| Home / trending | `src/components/home/*` | `server/services/trending.ts` |
| Mock mode | everything | `server/github/mock-data.ts`, `server/ai/mock-provider.ts` |

---

## Decisions that explain the code

These are the "why" behind the parts that look odd.

1. **One analysis, many views.** Analysis is expensive (GitHub calls), so it is computed once per repo + SHA and cached. Every AI task reuses it.
2. **Mock first.** `isMockRepo` (owner `mock` / `mock-owner`) plus a mock AI provider let dev and E2E run with no keys and no network. That is why so much test code assumes `mock`.
3. **Caps everywhere.** GitHub rate limits drive the numbers: 5,000 tree items, 1,200 file nodes, 300 folder nodes, 50 fetched file contents, 200 churn paths, 100 branches. The caps are product decisions, not bugs.
4. **Heuristic parsing, not AST.** Import resolution and manifest parsing use regex for speed and zero dependencies. Path aliases and many ecosystems are intentionally unsupported.
5. **Canvas over DOM.** The graph is painted on `<canvas>` because 1,000+ DOM nodes are too slow. That is why accessibility and hit-testing work differently there.
6. **Provider abstraction.** AI SDKs are dynamically imported behind `createProvider`; user keys are isolated per request and hashed for cache keys.
7. **Web-standard core.** The backend uses `Request`/`Response` so the same router runs on Vite, Bun, and Vercel. `handleNodeRequest` is the adapter.
8. **Security posture.** All output is escaped or sanitized, 5xx messages are hidden, tokens are HMAC-hashed, static paths use `safeJoin`.

---

## How to trace a bug

**Symptom in the UI:**
1. Find the component.
2. Find the hook or query it uses.
3. Follow `src/lib/apiClient.ts` to the endpoint.
4. Open `server/api-router.ts` and find the route module.
5. Follow the service to the data source.

**Symptom in the data:**
1. Start at `src/types/domain.ts` to confirm the shape.
2. Find the producer: `analyze-repo.ts`, `graph-builder.ts`, or the relevant parser.
3. Check the server LRU key. If the SHA is unchanged, you may be seeing cached output.

**Symptom in AI output:**
1. `server/ai/tasks/<task>.ts` builds the prompt.
2. `server/ai/service.ts` decides mock vs real and caches.
3. `server/ai/provider.ts` selects the provider.
4. Check `AI_PROVIDER` and whether a key is set.

**Symptom in search:**
1. `server/search/indexing-pipeline.ts` builds the index.
2. `server/search/search-engine.ts` queries it.
3. `server/search/vector-store.ts` holds it in memory.
4. Remember: the index is per process and does not refresh on its own.

---

## Known traps (do not rediscover these)

| Trap | Where | Effect |
| --- | --- | --- |
| Persisted UI state is wiped on reload | `VizPage.tsx:131-141`, `vizStore.ts:318-333` | `activeRepoKey` is not persisted, so the reset effect fires first |
| Pan/zoom re-renders the workspace | `ForceGraphCanvas.tsx:317-332`, whole-store `useVizStore()` | `zoom` is written to a store read wholesale |
| AI key auto-detect is bypassed | `server/ai/service.ts:120-126` | Key set + `AI_PROVIDER` unset returns mock |
| Index never refreshes | `server/router/search-routes.ts:65-70`, `indexing-pipeline.ts:59-66` | `previousSha` is never passed |
| 8 routes have no Vercel wrapper | `api/` vs `server/api-router.ts` | Branch/config/search 404 on Vercel |
| CSP hash mismatch | `server/utils/http.ts:67` | Inline theme script blocked in Docker |
| Two cache systems | React Query + module `Map` in AI/search | Stale answers, no invalidation |
| Compare uses only `data.graph` | `VizPage.tsx:143-151` | Deleted nodes cannot be selected |
| Branch ignored in AI/search | `useAiTasks.ts`, `useAiCenterState.ts`, `SearchPage.tsx` | Mermaid, ELI5, search use default branch |
| Search line number discarded | `SearchPage.tsx:82-98`, `CodeInspectorDock.tsx:197` | Inspector always opens line 1 |
| Route handlers ignore method | `server/router/*` | GET can trigger work |
| Dead UI tree | `src/components/ui/sidebar.tsx` and friends | ~1,000 lines never imported |

---

## Reading order to rebuild the model (about 90 minutes)

1. `README.md` + `ARCHITECTURE.md` (10 min): product and shape.
2. `src/types/domain.ts` (10 min): learn `RepoAnalysis` and `GraphData`.
3. `server/services/analyze-repo.ts` (15 min): the spine. Follow it top to bottom.
4. `server/api-router.ts` + `server/router/repo-routes.ts` (10 min): how requests become work.
5. `src/hooks/useAnalyzeRepo.ts` + `src/pages/VizPage.tsx` (15 min): how the app consumes analysis.
6. `src/stores/vizStore.ts` (10 min): what the UI remembers.
7. `src/features/graph/canvas/GraphCanvas.tsx` → `ForceGraphCanvas.tsx` (15 min): rendering and interaction.
8. `src/components/viz/AISidebar.tsx` (5 min): how actions are organized.

After that, read one feature at a time using the feature map above.

---

## Self-check: can you answer these?

1. What object does `/api/repo/analyze` return, and what is its cache key?
2. What is the difference between `RepoAnalysis`, `GraphData`, and workspace state?
3. Which three hosts call `handleApiRequest`, and what adapts each one?
4. Where would you add a new AI task? Name every file.
5. Where would you add a new graph overlay? Name the painting path.
6. Why is the graph canvas instead of DOM, and what does that cost?
7. What happens to the vector index on a Vercel cold start?
8. Why do most tests run without an API key?
9. Which state is persisted, and which is intentionally not?
10. What are the caps on tree items, file nodes, and churn paths, and why?

If you can answer 7 of 10, you have the model back.

---

## If you still decide to rewrite

Do not rewrite to recover context. Rewrite only if you are changing a constraint. The first constraint to decide is **hosting**:

- **Single Bun server or self-hosted:** the current stateful design is correct. Fix in place.
- **Vercel or multi-user SaaS:** move the vector store, indexing status, and caches out of process, add auth and quotas, and run indexing as a background job. That is an architecture change, not a UI rewrite.

If you do rewrite, carry over:

- `server/parser/*` (manifest, import, complexity)
- `server/github/fetch-tree.ts` (truncation and priority logic)
- `server/graph/graph-builder.ts` (caps and edges)
- `server/ai/provider.ts` + `service.ts` (fix the mock selection)
- `server/search/chunker.ts` + `vector-store.ts` (or replace the store deliberately)
- `src/features/graph/canvas/force/*` (layout and painting)
- Mermaid render sequencing
- mock fixtures and the E2E harness
- `server/utils/errors.ts`, `http.ts`, `safeJoin`

Drop:

- `src/components/ui/sidebar.tsx` and its dependency tree
- the dual cache system
- the persisted-store reset behavior
- the Express/Vercel documentation drift

---

## Keep the map fresh

- Update this file when a data contract or a host changes.
- Keep `AGENTS.md` factual: it currently says Express, but the server is `Bun.serve`.
- Record architectural decisions in a short ADR under `docs/` when you choose a hosting or persistence model.
- When a bug comes from a trap above, fix the trap instead of adding a workaround.
