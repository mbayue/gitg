# gitSdm Rewrite MVP: Design Spec

> **Archived.** This design was replaced by the gitg roadmap and ADRs. The files it describes are not the ones in this repository. For gitg, start with [AGENTS.md](../../AGENTS.md), [GLOSSARY.md](../../GLOSSARY.md) and [docs/adr/](../adr/).

**Status:** Approved for planning
**Date:** 2026-12-06
**Supersedes:** the v3 architecture for the rewritten app. The v3 codebase remains available as a reference implementation.

---

## 1. Goal

Rebuild gitSdm as a self-hosted, single-process Bun application that analyzes a public GitHub repository and lets one user explore its dependency graph and inspect file contents.

The rewrite exists to fix architecture, not features. It drops the serverless deployment model, the dual cache systems, and the feature surface that made the v3 code hard to reason about.

---

## 2. Decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Runtime | Bun 1.3.14, one process | The app is single-user and self-hosted; in-process state is acceptable |
| API | Hono on `Bun.serve` | Small, typed, standard middleware, easy to test with `app.request()` |
| Frontend | React 19 + Vite 8 + TanStack Query 5 + Zustand 5 + Tailwind 4 | Keep the proven stack; rewrite state usage with selectors |
| Graph | `react-force-graph-2d` | Fast path to a usable graph; custom painter can come later |
| GitHub access | Plain `fetch`, no Octokit | Fewer dependencies, easy to inject and test |
| Contracts | Zod schemas in `shared/`, types inferred | One source of truth for API and domain shapes |
| Cache | In-memory LRU behind a `Cache<T>` interface | Single process now, swappable for SQLite/Redis later |
| Auth | None | Personal/open-source tool; optional `GITHUB_TOKEN` only |
| Tests | `bun:test` unit tests, Playwright E2E offline | Matches v3 and keeps CI simple |

---

## 3. Scope

### In scope (v1)

- Home page with repo input.
- `POST /api/repo/analyze`: repo metadata, tree, dependencies, import edges, complexity, graph.
- `GET /api/repo/file`: file content for the inspector.
- Force-directed graph with node-type and extension filters.
- File list for keyboard-accessible selection.
- File inspector with syntax highlighting.
- In-memory cache keyed by `owner/repo@sha`.
- Mock repo for offline dev and E2E.
- Security headers, typed error envelope, request limits.
- CI: lint, typecheck, test, build, E2E.

### Out of scope (v1)

- AI features of any kind.
- Semantic search and embeddings.
- Churn, author, diff, and compare overlays.
- Contributors and commit timeline views.
- Architecture/Mermaid diagrams.
- Learning paths, refactor, roast, README generation.
- Auth, multi-user tenancy, quotas.
- Database persistence and background jobs.
- Vercel/serverless deployment.
- Private repositories beyond what a token can read. The token path is supported, but private-repo UX is not a v1 goal.

Each deferred feature can get its own plan later, on top of these contracts.

---

## 4. Success criteria

1. `bun install && bun dev` starts the app on one port.
2. Entering `mock/gitsdm` renders a graph, a file list, and a file inspector with content.
3. Entering a real public repo of moderate size renders a graph and inspects a file.
4. Re-analyzing the same repo at the same SHA does not re-fetch the tree.
5. `bun test` passes; `bun run typecheck` passes; `bun run lint` passes.
6. `bun run build` produces a bundle under the CI gate.
7. `bun run test:e2e` passes offline with no GitHub token.
8. Unit tests never touch the network.
9. A GitHub 404/403/429 returns a typed error without leaking the upstream body.
10. A path traversal attempt on the file route is rejected.

---

## 5. Architecture

```
Browser (React SPA)
  │  TanStack Query + Zustand selectors
  │  fetch /api/*
  ▼
Bun.serve
  ├─ /api/*  ──► Hono app ──► routes ──► services ──► GitHubClient / Cache
  └─ /*      ──► static files from dist/ + SPA fallback
```

The SPA and API run in the same process in production. In development, Vite serves the SPA and proxies `/api` to the Bun server, or the Bun server serves the built SPA. One process, one port in production.

### Layering rule

```
routes (HTTP, Zod)  ->  services (orchestration)  ->  github/parser/graph (pure or injected I/O)
```

- Routes do not call `fetch` or GitHub directly.
- Services receive `GitHubClient` and `Cache` via dependencies.
- Parser and graph modules are pure functions over data.
- Only `server/index.ts` uses Bun-specific APIs (`Bun.serve`, `Bun.file`).

---

## 6. Data contracts

All contracts live in `shared/` and are imported by both sides. The unchanged intent from v3 is preserved: one `RepoAnalysis` per repo-at-SHA.

```ts
// shared/domain.ts
export type NodeType = 'repo' | 'folder' | 'file' | 'package';
export type EdgeType = 'contains' | 'imports' | 'depends_on';
export type FileClass = 'entry' | 'config' | 'test' | 'source' | 'doc' | 'asset' | 'other';

export interface TreeItem {
  path: string;
  type: 'blob' | 'tree';
  sha: string;
  size?: number;
}

export interface TreeNode {
  path: string;
  name: string;
  type: 'file' | 'dir';
  fileClass?: FileClass;
  children?: TreeNode[];
}

export interface Dependency {
  name: string;
  version?: string;
  type: 'prod' | 'dev' | 'peer';
  ecosystem: 'npm' | 'python' | 'go' | 'rust' | 'java' | 'docker';
}

export interface RepoMeta {
  owner: string;
  repo: string;
  fullName: string;
  description: string | null;
  stars: number;
  language: string | null;
  defaultBranch: string;
  sha: string;
  url: string;
}

export interface GraphNode {
  id: string;
  type: NodeType;
  data: {
    label: string;
    path?: string;
    extension?: string;
    ecosystem?: string;
    version?: string;
    fileClass?: FileClass;
    loc?: number;
    importCount?: number;
    exportCount?: number;
    complexityScore?: number;
  };
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface RepoAnalysis {
  meta: RepoMeta;
  tree: TreeNode[];
  treeTruncated: boolean;
  dependencies: Dependency[];
  graph: GraphData;
  importantFiles: string[];
  totalFiles: number;
}

export interface FileContent {
  path: string;
  content: string;
  truncated: boolean;
  language: string;
}
```

```ts
// shared/schemas.ts
export const analyzeRequestSchema = z.object({
  owner: z.string().min(1).max(39),
  repo: z.string().min(1).max(100),
  branch: z.string().min(1).max(255).optional(),
});

export const fileQuerySchema = z.object({
  owner: z.string().min(1).max(39),
  repo: z.string().min(1).max(100),
  branch: z.string().min(1).max(255).optional(),
  path: z
    .string()
    .min(1)
    .max(1024)
    .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'invalid path'),
});
```

Error envelope for every non-2xx response:

```json
{ "error": { "code": "REPO_NOT_FOUND", "message": "Repository not found or private" } }
```

---

## 7. File structure

```
gitsdm/
├── package.json
├── tsconfig.json
├── tsconfig.node.json
├── vite.config.ts
├── eslint.config.js
├── bunfig.toml
├── playwright.config.ts
├── index.html
├── shared/
│   ├── domain.ts
│   ├── schemas.ts
│   ├── api.ts
│   └── schemas.test.ts
├── server/
│   ├── index.ts              # Bun.serve + static/SPA
│   ├── app.ts                # Hono app and routes
│   ├── app.test.ts
│   ├── errors.ts             # GitHubError, AppError, envelope
│   ├── errors.test.ts
│   ├── cache.ts              # Cache<T> + LRU
│   ├── cache.test.ts
│   ├── log.ts                # structured server logs
│   ├── static.ts             # safeJoin + static/SPA
│   ├── static.test.ts
│   ├── github/
│   │   ├── client.ts         # GitHubClient + createGitHubClient
│   │   ├── client.test.ts
│   │   ├── tree.ts           # select/build/important files
│   │   ├── tree.test.ts
│   │   └── mock.ts           # mock/gitsdm fixture
│   ├── parser/
│   │   ├── classify.ts
│   │   ├── classify.test.ts
│   │   ├── dependencies.ts
│   │   ├── dependencies.test.ts
│   │   ├── imports.ts
│   │   ├── imports.test.ts
│   │   ├── complexity.ts
│   │   └── complexity.test.ts
│   ├── graph/
│   │   ├── builder.ts
│   │   └── builder.test.ts
│   └── services/
│       ├── analyze.ts
│       ├── analyze.test.ts
│       ├── file.ts
│       └── file.test.ts
├── src/
│   ├── main.tsx
│   ├── app/
│   │   ├── providers.tsx
│   │   └── router.tsx
│   ├── pages/
│   │   ├── HomePage.tsx
│   │   └── RepoPage.tsx
│   ├── hooks/
│   │   ├── useAnalyzeRepo.ts
│   │   └── useFile.ts
│   ├── lib/
│   │   ├── api.ts
│   │   ├── api.test.ts
│   │   ├── repo-input.ts
│   │   └── repo-input.test.ts
│   ├── stores/
│   │   └── workspace.ts
│   ├── components/
│   │   └── RepoInput.tsx
│   ├── features/
│   │   ├── graph/
│   │   │   ├── GraphView.tsx
│   │   │   ├── graph-data.ts
│   │   │   ├── graph-data.test.ts
│   │   │   ├── filters.ts
│   │   │   └── filters.test.ts
│   │   ├── explorer/
│   │   │   ├── FileList.tsx
│   │   │   └── flatten.ts
│   │   └── inspector/
│   │       ├── InspectorPanel.tsx
│   │       ├── highlight.ts
│   │       └── highlight.test.ts
│   └── styles.css
├── e2e/
│   ├── home.e2e.ts
│   └── repo.e2e.ts
└── .github/workflows/ci.yml
```

---

## 8. Porting map

### Keep, port with tests

| v3 source | New home | Change |
| --- | --- | --- |
| `server/github/fetch-tree.ts` | `server/github/tree.ts` | Split tree selection from tree building; remove contributors/timeline |
| `server/parser/file-classifier.ts` | `server/parser/classify.ts` | Keep heuristics |
| `server/parser/import-resolver.ts` | `server/parser/imports.ts` | Keep relative-import regexes |
| `server/parser/complexity-analyzer.ts` | `server/parser/complexity.ts` | Keep scoring |
| `server/parser/manifest-parsers/*` | `server/parser/dependencies.ts` | Start with npm, pip, go, cargo; drop the rest |
| `server/graph/graph-builder.ts` | `server/graph/builder.ts` | Keep caps and edge types; drop churn/complexity overlays from node data except fields |
| `src/features/graph/force/buildForceGraphData.ts` | `src/features/graph/graph-data.ts` | Simplify to degree and color |
| `src/features/graph/canvas/helpers/filters.ts` | `src/features/graph/filters.ts` | Keep type and extension filtering |
| `server/utils/errors.ts` | `server/errors.ts` | Keep sanitized errors; simplify |
| `server/api-router.ts` security headers | `server/app.ts` | Move to Hono middleware |

### Rewrite

- Routing: Hono instead of hand-matched pathnames.
- Contracts: one `shared/` package instead of duplicated `src/types` and server imports.
- Cache: one `Cache<T>` interface instead of five prefix buckets.
- Frontend state: selector reads, URL as source of truth for repo/branch/selected file.
- Tests: port the pure tests; add route-level tests with `app.request()`; add DOM-free component tests.

### Drop

- Octokit, all AI SDKs, Mermaid, recharts, jsPDF, html-to-image, the vector store, the indexing pipeline, the churn service, the npm registry client, the dependency health report, the timeline and contributors views, the dead `ui/sidebar` tree.

---

## 9. Testing strategy

| Layer | Tool | Rule |
| --- | --- | --- |
| Pure modules (parser, graph, contracts) | `bun:test` | No I/O |
| GitHub client | `bun:test` with injected `fetch` | No network |
| Services | `bun:test` with fake `GitHubClient` and fake `Cache` | No network |
| Routes | `bun:test` via `app.request()` | No listening server |
| Static/SPA | `bun:test` on `safeJoin` and handler | No filesystem outside temp |
| E2E | Playwright + mock repo | No network, no token |

Every task below follows red-green-commit.

---

## 10. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Tree truncation changes graph quality | Port `selectTreeItems` priority logic and test that manifests survive |
| GitHub rate limits | Cap fetched contents at 50, cache by SHA, support optional token, surface 403/429 |
| Parser scope creep | v1 supports npm, pip, go, cargo only; everything else is inventory-only |
| Canvas is hard to test | File list is the primary accessible/testable selection path; E2E asserts status counts |
| Quiet regressions during porting | Copy v3 tests where the contract is unchanged; add route integration tests |
| Cache hides changes | Cache key includes SHA; test that a new SHA bypasses the hit |

---

## 11. Cutover

1. Create a new repository or branch named `rewrite`.
2. Keep v3 running and available as the reference.
3. Port one module at a time with its tests.
4. Ship the MVP when the success criteria pass.
5. Only then decide whether to archive v3 or continue feature work on the new base.

No big-bang cutover. No deletion of v3 until the MVP has been used on at least three real repositories.
