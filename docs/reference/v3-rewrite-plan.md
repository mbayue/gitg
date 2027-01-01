# gitSdm Rewrite MVP Implementation Plan

> **Archived.** This plan was replaced by the gitg [roadmap](../roadmap.md); do not implement it. The files it describes are not the ones in this repository. For gitg, start with [AGENTS.md](../../AGENTS.md), [GLOSSARY.md](../../GLOSSARY.md) and [docs/adr/](../adr/).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild gitSdm as a self-hosted Bun app where one user can analyze a GitHub repo, explore its dependency graph, and inspect file contents.

**Architecture:** A single Bun process serves a Hono API and a React SPA. `RepoAnalysis` is the one fact sheet per repo-at-SHA; `GraphData` is its render projection. GitHub access is a `GitHubClient` interface injected into services, and the cache is a `Cache<T>` interface backed by an in-memory LRU. Parser and graph modules are pure functions.

**Tech Stack:** Bun 1.3.14, Hono 4, Zod 4, React 19, Vite 8, TanStack Query 5, Zustand 5, Tailwind 4, `react-force-graph-2d`, `highlight.js`, `dompurify`, `lru-cache`, `bun:test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-06-gitsdm-rewrite-mvp.md`

## Global Constraints

- Bun `1.3.14`; `packageManager` is `bun@1.3.14`; CI pins the same version.
- TypeScript strict, `noUnusedLocals`, `noUnusedParameters`, `isolatedModules`.
- No `any`, `@ts-ignore`, or `@ts-expect-error` in production code.
- No `console.*` in `src/`; server logging goes through `server/log.ts`.
- Unit tests never touch the network; inject `fetch`, `GitHubClient`, and `Cache`.
- Caps: `MAX_TREE_ITEMS=5000`, `MAX_FOLDER_NODES=300`, `MAX_FILE_NODES=1200`, `MAX_CONTENT_FILES=50`, `MAX_FILE_CHARS=50000`.
- Every non-2xx API response is `{ "error": { "code": string, "message": string } }`.
- 5xx responses never echo the original error message.
- Path aliases: `@/` -> `src/`, `@server/` -> `server/`, `@shared/` -> `shared/`.
- Commits use Conventional Commits (`feat:`, `test:`, `chore:`).
- E2E runs offline against the `mock/gitsdm` fixture.

## Review Focus

These are the input classes most likely to break a real user, each pinned by a test in the task that owns the code.

1. A repo with more than 5,000 tree items must still return a usable graph and `treeTruncated: true`, not hang or 500. Tests in Tasks 3 and 7.
2. A repo with no manifest and no source files must still render a repo/folder graph and allow inspection, with no crash. Tests in Tasks 6 and 7.
3. A file path containing `..`, a leading `/`, or percent-encoded traversal must be rejected at the schema, route, and static-file layers. Tests in Tasks 1, 8, 9, and 10.
4. A GitHub 404, 403, or 429 must map to a typed status with a sanitized message and no upstream body leaked. Tests in Tasks 2 and 9.
5. A branch containing `/` and a file path containing spaces or unicode must round-trip through URL encoding. Tests in Tasks 1, 2, and 11.

---

## Task 1: Project scaffold and shared contracts

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.node.json`, `vite.config.ts`, `eslint.config.js`, `bunfig.toml`, `.gitignore`
- Create: `shared/domain.ts`, `shared/schemas.ts`, `shared/api.ts`
- Test: `shared/schemas.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `RepoAnalysis`, `GraphData`, `TreeItem`, `TreeNode`, `Dependency`, `RepoMeta`, `GraphNode`, `GraphEdge`, `FileContent` (all from `@shared/domain`); `analyzeRequestSchema`, `fileQuerySchema`; `AnalyzeRequest`, `FileQuery`, `ApiErrorBody` (from `@shared/api`).

- [ ] **Step 1: Create the scaffold**

Create `package.json` with the scripts `dev`, `dev:api`, `build`, `start`, `test`, `test:e2e`, `lint`, `typecheck`; dependencies `hono`, `zod`, `react`, `react-dom`, `react-router-dom`, `@tanstack/react-query`, `zustand`, `react-force-graph-2d`, `highlight.js`, `dompurify`, `lru-cache`; dev dependencies `vite`, `@vitejs/plugin-react`, `@tailwindcss/vite`, `tailwindcss`, `typescript`, `eslint`, `@eslint/js`, `typescript-eslint`, `globals`, `@types/react`, `@types/react-dom`, `@types/bun`, `@playwright/test`. Set `"type": "module"` and `"packageManager": "bun@1.3.14"`.

Create the TypeScript configs with the three path aliases. Create `vite.config.ts` with React and Tailwind plugins and a dev proxy from `/api` to `http://localhost:3000`. Create `bunfig.toml` with `pathIgnorePatterns = ["e2e/**"]`. Then run:

```bash
bun install
```

- [ ] **Step 2: Write the failing contract tests**

```ts
// shared/schemas.test.ts
import { describe, expect, it } from 'bun:test';
import { analyzeRequestSchema, fileQuerySchema } from './schemas';

describe('analyzeRequestSchema', () => {
  it('accepts a branch containing a slash', () => {
    expect(analyzeRequestSchema.parse({ owner: 'mock', repo: 'gitsdm', branch: 'feature/x' }))
      .toEqual({ owner: 'mock', repo: 'gitsdm', branch: 'feature/x' });
  });

  it('rejects an empty owner and an owner longer than 39', () => {
    expect(analyzeRequestSchema.safeParse({ owner: '', repo: 'x' }).success).toBe(false);
    expect(analyzeRequestSchema.safeParse({ owner: 'a'.repeat(40), repo: 'x' }).success).toBe(false);
  });
});

describe('fileQuerySchema', () => {
  it('accepts a nested path with spaces and unicode', () => {
    expect(fileQuerySchema.safeParse({ owner: 'o', repo: 'r', path: 'src/my file.ts' }).success).toBe(true);
    expect(fileQuerySchema.safeParse({ owner: 'o', repo: 'r', path: 'src/café.ts' }).success).toBe(true);
  });

  it('rejects traversal and absolute paths', () => {
    expect(fileQuerySchema.safeParse({ owner: 'o', repo: 'r', path: '../secret' }).success).toBe(false);
    expect(fileQuerySchema.safeParse({ owner: 'o', repo: 'r', path: 'src/../../secret' }).success).toBe(false);
    expect(fileQuerySchema.safeParse({ owner: 'o', repo: 'r', path: '/etc/passwd' }).success).toBe(false);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `bun test shared/schemas.test.ts`
Expected: FAIL because `./schemas` does not exist.

- [ ] **Step 4: Implement the contracts**

Create `shared/domain.ts` with the exact interfaces from Spec §6. Create `shared/schemas.ts` with `analyzeRequestSchema` and `fileQuerySchema` exactly as in Spec §6, and export `type AnalyzeRequestInput = z.infer<typeof analyzeRequestSchema>` and `type FileQueryInput = z.infer<typeof fileQuerySchema>`. Create `shared/api.ts` with:

```ts
import type { FileContent, RepoAnalysis } from './domain';

export interface AnalyzeRequest { owner: string; repo: string; branch?: string }
export interface FileQuery { owner: string; repo: string; branch?: string; path: string }
export type AnalyzeResponse = RepoAnalysis;
export type FileResponse = FileContent;
export interface ApiErrorBody { error: { code: string; message: string } }
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `bun test shared/schemas.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add package.json bun.lock tsconfig.json tsconfig.node.json vite.config.ts eslint.config.js bunfig.toml .gitignore shared
git commit -m "chore: scaffold rewrite and add shared contracts"
```

---

## Task 2: GitHub client, error types, and mock client

**Files:**
- Create: `server/errors.ts`, `server/errors.test.ts`
- Create: `server/github/client.ts`, `server/github/client.test.ts`
- Create: `server/github/mock.ts`
- Test: `server/github/client.test.ts`, `server/errors.test.ts`

**Interfaces:**
- Consumes: `TreeItem` from `@shared/domain`.
- Produces: `class AppError extends Error { status: number; code: string }`, `class GitHubError extends AppError`; `interface RepoInfo`; `type FetchLike`; `interface GitHubClient` with `getRepo`, `getRef`, `getTree`, and `getFile`; `createGitHubClient(options?: { token?: string; fetch?: FetchLike }): GitHubClient`; `createMockGitHubClient(): GitHubClient`; `withMock(github: GitHubClient, mock: GitHubClient): GitHubClient`.

- [ ] **Step 1: Write the failing client and error tests**

```ts
// server/github/client.test.ts
import { describe, expect, it } from 'bun:test';
import { createGitHubClient, createMockGitHubClient, withMock, type FetchLike } from './client';

const fetchImpl: FetchLike = async (input, init) => {
  if (input.includes('/repos/missing/')) return new Response('not found', { status: 404 });
  const repoMatch = input.match(/\/repos\/([^/]+)\/([^/]+)$/);
  if (repoMatch) {
    const [, owner, repo] = repoMatch;
    return Response.json({
      full_name: `${owner}/${repo}`, description: 'fixture', stargazers_count: 1,
      language: 'TypeScript', default_branch: 'main', html_url: `https://github.com/${owner}/${repo}`,
    });
  }
  if (input.includes('/commits/')) return Response.json({ sha: 'sha1' });
  if (input.includes('/git/trees/')) {
    return Response.json({ tree: [{ path: 'src/index.ts', type: 'blob', sha: 'b1' }], truncated: false });
  }
  if (input.includes('/contents/')) return new Response('export const x = 1;');
  return new Response('not found', { status: 404 });
};

describe('createGitHubClient', () => {
  it('maps repo metadata and resolves the default branch SHA', async () => {
    const client = createGitHubClient({ fetch: fetchImpl });
    expect(await client.getRepo('mock', 'gitsdm')).toMatchObject({
      fullName: 'mock/gitsdm', defaultBranch: 'main', sha: 'sha1', stars: 1,
    });
  });

  it('resolves an explicit branch to a SHA', async () => {
    const client = createGitHubClient({ fetch: fetchImpl });
    expect(await client.getRef('mock', 'gitsdm', 'feature/x')).toBe('sha1');
  });

  it('encodes a branch with a slash in the tree request', async () => {
    const urls: string[] = [];
    const client = createGitHubClient({
      fetch: async (input, init) => { urls.push(input); return fetchImpl(input, init); },
    });
    await client.getTree('mock', 'gitsdm', 'feature/x');
    expect(urls[0]).toContain('feature%2Fx');
  });

  it('decodes raw file content', async () => {
    const client = createGitHubClient({ fetch: fetchImpl });
    expect(await client.getFile('mock', 'gitsdm', 'src/index.ts', 'main')).toContain('export const x');
  });

  it('maps a 404 to a typed GitHubError', async () => {
    const client = createGitHubClient({ fetch: fetchImpl });
    await expect(client.getRepo('missing', 'repo')).rejects.toMatchObject({
      status: 404, code: 'REPO_NOT_FOUND',
    });
  });
});

describe('withMock', () => {
  it('routes the mock owner to the mock client and others to the real client', async () => {
    const real = createGitHubClient({ fetch: fetchImpl });
    const client = withMock(real, createMockGitHubClient());
    expect((await client.getRepo('mock', 'gitsdm')).sha).toBe('mock-sha');
    expect((await client.getRepo('mock', 'gitsdm')).fullName).toBe('mock/gitsdm');
    expect((await client.getRepo('real', 'repo')).fullName).toBe('real/repo');
  });
});
```

```ts
// server/errors.test.ts
import { describe, expect, it } from 'bun:test';
import { AppError, GitHubError, toErrorResponse } from './errors';

describe('toErrorResponse', () => {
  it('preserves a 4xx AppError message', () => {
    expect(toErrorResponse(new AppError(400, 'BAD_REQUEST', 'bad input')))
      .toEqual({ status: 400, body: { error: { code: 'BAD_REQUEST', message: 'bad input' } } });
  });

  it('hides a 5xx message', () => {
    expect(toErrorResponse(new Error('database password is hunter2')))
      .toEqual({ status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } } });
  });

  it('maps GitHubError status and code', () => {
    expect(toErrorResponse(new GitHubError(429, 'RATE_LIMITED', 'slow down')))
      .toEqual({ status: 429, body: { error: { code: 'RATE_LIMITED', message: 'slow down' } } });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test server/github/client.test.ts server/errors.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement errors, client, and mock**

`server/errors.ts`:

```ts
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export class GitHubError extends AppError {}
export function toErrorResponse(error: unknown): { status: number; body: ApiErrorBody };
```

`toErrorResponse` returns the AppError status/code/message for 4xx, and `500 / INTERNAL_ERROR / "Internal server error"` for anything else.

`server/github/client.ts`:

```ts
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export interface RepoInfo {
  owner: string; repo: string; fullName: string; description: string | null;
  stars: number; language: string | null; defaultBranch: string; sha: string; url: string;
}
export interface GitHubClient {
  getRepo(owner: string, repo: string): Promise<RepoInfo>;
  getTree(owner: string, repo: string, ref: string): Promise<{ items: TreeItem[]; truncated: boolean }>;
  getFile(owner: string, repo: string, path: string, ref: string): Promise<string>;
}
export function createGitHubClient(options?: { token?: string; fetch?: FetchLike }): GitHubClient;
export function createMockGitHubClient(): GitHubClient;
export function withMock(github: GitHubClient, mock: GitHubClient): GitHubClient;
```

Implementation notes: send `Accept: application/vnd.github+json`, `User-Agent: gitsdm`, and `Authorization: Bearer <token>` when a token exists. `getRepo` makes two requests: `/repos/{owner}/{repo}` and `/repos/{owner}/{repo}/commits/{default_branch}`. Map 404 to `REPO_NOT_FOUND`, 401 to `UNAUTHORIZED`, 403/429 to `RATE_LIMITED`, other non-2xx to `GITHUB_ERROR`. `getFile` sends `Accept: application/vnd.github.raw` and returns `res.text()`.

`createMockGitHubClient` returns a fixed `mock/gitsdm` repo with `sha: 'mock-sha'`, `defaultBranch: 'main'`, and these files: `package.json`, `README.md`, `src/index.ts`, `src/utils.ts`, `src/components/App.tsx`, `test/index.test.ts`. `src/index.ts` imports `./utils` and exports a function. All other paths throw `GitHubError(404, 'FILE_NOT_FOUND', 'File not found')`.

`withMock` delegates per method based on `owner === 'mock'`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test server/github/client.test.ts server/errors.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add server/errors.ts server/errors.test.ts server/github
git commit -m "feat: add GitHub client, typed errors, and mock repo"
```

---

## Task 3: Tree selection, tree building, and file classification

**Files:**
- Create: `server/github/tree.ts`, `server/github/tree.test.ts`
- Create: `server/parser/classify.ts`, `server/parser/classify.test.ts`

**Interfaces:**
- Consumes: `TreeItem`, `TreeNode`, `FileClass` from `@shared/domain`.
- Produces: `MAX_TREE_ITEMS = 5000`; `selectTreeItems(items: TreeItem[], max?: number): { items: TreeItem[]; truncated: boolean }`; `buildTree(items: TreeItem[]): TreeNode[]`; `findImportantFiles(items: TreeItem[]): string[]`; `classifyFile(path: string): FileClass`; `annotateTree(nodes: TreeNode[]): TreeNode[]`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/github/tree.test.ts
import { describe, expect, it } from 'bun:test';
import type { TreeItem } from '@shared/domain';
import { buildTree, findImportantFiles, selectTreeItems } from './tree';

describe('selectTreeItems', () => {
  it('keeps manifest files when the tree is truncated', () => {
    const items: TreeItem[] = Array.from({ length: 6000 }, (_, i) => ({
      path: `src/f${i}.ts`, type: 'blob', sha: `s${i}`,
    }));
    items.push({ path: 'package.json', type: 'blob', sha: 'manifest' });
    const result = selectTreeItems(items, 5000);
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(5000);
    expect(result.items.some((item) => item.path === 'package.json')).toBe(true);
  });
});

describe('buildTree', () => {
  it('nests files under directory nodes', () => {
    const tree = buildTree([
      { path: 'src/utils/x.ts', type: 'blob', sha: 'a' },
      { path: 'README.md', type: 'blob', sha: 'b' },
    ]);
    expect(tree.map((n) => n.name)).toEqual(['src', 'README.md']);
    expect(tree[0]?.children?.[0]?.path).toBe('src/utils');
  });
});

describe('findImportantFiles', () => {
  it('ranks entry and config files above docs', () => {
    const files = findImportantFiles([
      { path: 'docs/guide.md', type: 'blob', sha: '1' },
      { path: 'src/index.ts', type: 'blob', sha: '2' },
      { path: 'package.json', type: 'blob', sha: '3' },
    ]);
    expect(files[0]).toBe('package.json');
    expect(files).toContain('src/index.ts');
  });
});
```

```ts
// server/parser/classify.test.ts
import { describe, expect, it } from 'bun:test';
import { classifyFile } from './classify';

describe('classifyFile', () => {
  it('classifies common paths', () => {
    expect(classifyFile('package.json')).toBe('config');
    expect(classifyFile('src/index.ts')).toBe('entry');
    expect(classifyFile('src/utils.test.ts')).toBe('test');
    expect(classifyFile('README.md')).toBe('doc');
    expect(classifyFile('public/logo.png')).toBe('asset');
    expect(classifyFile('src/app.ts')).toBe('source');
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test server/github/tree.test.ts server/parser/classify.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the modules**

`selectTreeItems` sorts blobs into three groups: manifests (`package.json`, `requirements.txt`, `go.mod`, `Cargo.toml`, `pom.xml`, `Dockerfile`, `README.md`), source files (extension in `.ts,.tsx,.js,.jsx,.py,.go,.rs,.java`), and everything else. It concatenates the groups, slices to `max`, and returns `truncated: items.length > max`. Preserve original order inside a group.

`buildTree` creates every intermediate directory node, attaches files, and sorts children with directories first, then by name.

`findImportantFiles` scores each path by class (`entry` 100, `config` 90, `source` 60, `test` 30, `doc` 20, `asset` 5, `other` 0), adds a small bonus for shallow paths, sorts descending, and returns the top 20 paths.

`classifyFile` uses path and basename heuristics: `index.*` or `main.*` is `entry`; names containing `.test.`, `.spec.`, or under `test/`/`tests/`/`__tests__/` are `test`; manifest and config names are `config`; `README*`, `*.md` under `docs/`, or `LICENSE` are `doc`; image/font names are `asset`; source extensions are `source`; otherwise `other`.

`annotateTree` recursively sets `fileClass` on file nodes.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test server/github/tree.test.ts server/parser/classify.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add server/github/tree.ts server/github/tree.test.ts server/parser/classify.ts server/parser/classify.test.ts
git commit -m "feat: add tree selection, tree building, and file classification"
```

---

## Task 4: Dependency parsing

**Files:**
- Create: `server/parser/dependencies.ts`, `server/parser/dependencies.test.ts`

**Interfaces:**
- Consumes: `Dependency` from `@shared/domain`.
- Produces: `parseDependencies(files: ReadonlyMap<string, string>): Dependency[]`.

- [ ] **Step 1: Write the failing test**

```ts
// server/parser/dependencies.test.ts
import { describe, expect, it } from 'bun:test';
import { parseDependencies } from './dependencies';

describe('parseDependencies', () => {
  it('parses npm production and dev dependencies', () => {
    const files = new Map([
      ['package.json', JSON.stringify({
        dependencies: { react: '^19.0.0' },
        devDependencies: { vite: '^8.0.0' },
        peerDependencies: { zod: '^4.0.0' },
      })],
    ]);
    expect(parseDependencies(files)).toEqual([
      { name: 'react', version: '^19.0.0', type: 'prod', ecosystem: 'npm' },
      { name: 'vite', version: '^8.0.0', type: 'dev', ecosystem: 'npm' },
      { name: 'zod', version: '^4.0.0', type: 'peer', ecosystem: 'npm' },
    ]);
  });

  it('parses python, go, and rust manifests', () => {
    const files = new Map([
      ['requirements.txt', '# comment\nrequests==2.31.0\n'],
      ['go.mod', 'module example.com/app\nrequire github.com/x/y v1.2.3\n'],
      ['Cargo.toml', '[dependencies]\nserde = "1.0"\n'],
    ]);
    const deps = parseDependencies(files);
    expect(deps).toContainEqual({ name: 'requests', version: '2.31.0', type: 'prod', ecosystem: 'python' });
    expect(deps).toContainEqual({ name: 'github.com/x/y', version: 'v1.2.3', type: 'prod', ecosystem: 'go' });
    expect(deps).toContainEqual({ name: 'serde', version: '1.0', type: 'prod', ecosystem: 'rust' });
  });

  it('deduplicates and sorts', () => {
    const files = new Map([
      ['a/package.json', JSON.stringify({ dependencies: { react: '1' } })],
      ['b/package.json', JSON.stringify({ dependencies: { react: '1' } })],
    ]);
    expect(parseDependencies(files)).toEqual([
      { name: 'react', version: '1', type: 'prod', ecosystem: 'npm' },
    ]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test server/parser/dependencies.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement `parseDependencies`**

Dispatch by basename. Parse `package.json` as JSON with `dependencies`, `devDependencies`, `peerDependencies`. Parse `requirements.txt` line by line, accepting `name==version`, `name>=version`, and bare names; skip comments and blanks. Parse `go.mod` for `require name version` lines and names inside `require ( ... )` blocks. Parse `Cargo.toml` for `[dependencies]` and `[dev-dependencies]` sections, accepting `name = "version"`. Deduplicate by `${ecosystem}:${name}:${type}` and sort by ecosystem, name, type.

- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test server/parser/dependencies.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add server/parser/dependencies.ts server/parser/dependencies.test.ts
git commit -m "feat: parse npm, python, go, and rust dependencies"
```

---

## Task 5: Import edges and complexity

**Files:**
- Create: `server/parser/imports.ts`, `server/parser/imports.test.ts`
- Create: `server/parser/complexity.ts`, `server/parser/complexity.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `interface ImportEdge { from: string; to: string }`; `buildImportEdges(files: ReadonlyMap<string, string>, allPaths: ReadonlySet<string>): ImportEdge[]`; `interface Complexity { loc: number; importCount: number; exportCount: number; complexityScore: number }`; `analyzeComplexity(path: string, content: string): Complexity`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/parser/imports.test.ts
import { describe, expect, it } from 'bun:test';
import { buildImportEdges } from './imports';

describe('buildImportEdges', () => {
  it('resolves relative TypeScript imports', () => {
    const files = new Map([
      ['src/index.ts', "import { a } from './utils';\nexport const x = a;\n"],
      ['src/utils.ts', 'export const a = 1;\n'],
    ]);
    expect(buildImportEdges(files, new Set(files.keys()))).toEqual([
      { from: 'src/index.ts', to: 'src/utils.ts' },
    ]);
  });

  it('resolves index files and ignores external modules', () => {
    const files = new Map([
      ['src/index.ts', "import { b } from './lib';\nimport React from 'react';\n"],
      ['src/lib/index.ts', 'export const b = 1;\n'],
    ]);
    expect(buildImportEdges(files, new Set(files.keys()))).toEqual([
      { from: 'src/index.ts', to: 'src/lib/index.ts' },
    ]);
  });
});
```

```ts
// server/parser/complexity.test.ts
import { describe, expect, it } from 'bun:test';
import { analyzeComplexity } from './complexity';

describe('analyzeComplexity', () => {
  it('counts non-empty lines, imports, and exports', () => {
    const result = analyzeComplexity('src/index.ts', "import x from './x';\nexport const y = 1;\n\n");
    expect(result.loc).toBe(2);
    expect(result.importCount).toBe(1);
    expect(result.exportCount).toBe(1);
    expect(result.complexityScore).toBeGreaterThan(0);
    expect(result.complexityScore).toBeLessThanOrEqual(1);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test server/parser/imports.test.ts server/parser/complexity.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement imports and complexity**

`buildImportEdges` matches `import ... from '<path>'`, `export ... from '<path>'`, and `require('<path>')` for `.ts/.tsx/.js/.jsx`, `from .<path> import` for Python, and quoted relative paths for Go. Resolve relative to the importer's directory; try the exact path, then the path plus each source extension, then `index.*` inside a directory. Emit only when the resolved path exists in `allPaths`. Deduplicate and sort.

`analyzeComplexity` counts non-empty lines as `loc`, regex matches of imports and exports, and computes `complexityScore = Math.min(1, (loc / 300) * 0.5 + (importCount / 20) * 0.3 + (exportCount / 20) * 0.2)`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test server/parser/imports.test.ts server/parser/complexity.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add server/parser/imports.ts server/parser/imports.test.ts server/parser/complexity.ts server/parser/complexity.test.ts
git commit -m "feat: resolve relative imports and score complexity"
```

---

## Task 6: Graph builder

**Files:**
- Create: `server/graph/builder.ts`, `server/graph/builder.test.ts`

**Interfaces:**
- Consumes: `TreeNode`, `Dependency`, `GraphData`, `GraphNode`, `GraphEdge` from `@shared/domain`; `ImportEdge` from `@server/parser/imports`; `Complexity` from `@server/parser/complexity`.
- Produces: `MAX_FOLDER_NODES = 300`, `MAX_FILE_NODES = 1200`; `interface BuildGraphInput { owner: string; repo: string; tree: TreeNode[]; dependencies: Dependency[]; imports: ImportEdge[]; complexity: ReadonlyMap<string, Complexity> }`; `buildGraph(input: BuildGraphInput): GraphData`.

- [ ] **Step 1: Write the failing test**

```ts
// server/graph/builder.test.ts
import { describe, expect, it } from 'bun:test';
import { buildTree } from '@server/github/tree';
import { buildGraph, MAX_FILE_NODES } from './builder';

const tree = buildTree([
  { path: 'src/index.ts', type: 'blob', sha: '1' },
  { path: 'src/utils.ts', type: 'blob', sha: '2' },
  { path: 'package.json', type: 'blob', sha: '3' },
]);

describe('buildGraph', () => {
  it('creates repo, folder, file, and package nodes with typed edges', () => {
    const graph = buildGraph({
      owner: 'o', repo: 'r', tree,
      dependencies: [{ name: 'react', version: '19', type: 'prod', ecosystem: 'npm' }],
      imports: [{ from: 'src/index.ts', to: 'src/utils.ts' }],
      complexity: new Map(),
    });
    expect(graph.nodes.map((n) => n.id)).toContain('repo:o/r');
    expect(graph.nodes.map((n) => n.id)).toContain('folder:src');
    expect(graph.nodes.map((n) => n.id)).toContain('file:src/index.ts');
    expect(graph.nodes.map((n) => n.id)).toContain('package:npm:react');
    expect(graph.edges).toContainEqual({
      id: 'imports:src/index.ts->src/utils.ts',
      source: 'file:src/index.ts', target: 'file:src/utils.ts', type: 'imports',
    });
  });

  it('caps file nodes', () => {
    const many = buildTree(Array.from({ length: 1500 }, (_, i) => ({
      path: `src/f${i}.ts`, type: 'blob' as const, sha: `${i}`,
    })));
    const graph = buildGraph({
      owner: 'o', repo: 'r', tree: many, dependencies: [], imports: [], complexity: new Map(),
    });
    expect(graph.nodes.filter((n) => n.type === 'file')).toHaveLength(MAX_FILE_NODES);
  });

  it('keeps a repo-only graph when there are no manifests or source files', () => {
    const empty = buildGraph({
      owner: 'o', repo: 'r', tree: [], dependencies: [], imports: [], complexity: new Map(),
    });
    expect(empty.nodes.map((n) => n.id)).toEqual(['repo:o/r']);
    expect(empty.edges).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test server/graph/builder.test.ts`
Expected: FAIL because `./builder` does not exist.

- [ ] **Step 3: Implement `buildGraph`**

Create the repo node. Walk the tree: create a folder node per directory (cap 300) and a file node per file (cap 1200), adding a `contains` edge from parent to child. Create package nodes from dependencies and `depends_on` edges from the repo node. Convert each `ImportEdge` whose two endpoints both exist into an `imports` edge. Attach `loc`, `importCount`, `exportCount`, and `complexityScore` from the complexity map to file nodes. Use stable IDs (`file:${path}`, `folder:${path}`, `package:${ecosystem}:${name}`, `repo:${owner}/${repo}`).

- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test server/graph/builder.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add server/graph/builder.ts server/graph/builder.test.ts
git commit -m "feat: build capped dependency graph"
```

---

## Task 7: Cache and analyze service

**Files:**
- Create: `server/cache.ts`, `server/cache.test.ts`
- Create: `server/services/analyze.ts`, `server/services/analyze.test.ts`

**Interfaces:**
- Consumes: `GitHubClient`, `RepoInfo` from `@server/github/client`; `selectTreeItems`, `buildTree`, `findImportantFiles` from `@server/github/tree`; `annotateTree` from `@server/parser/classify`; `parseDependencies`, `buildImportEdges`, `analyzeComplexity`, `buildGraph`.
- Produces: `interface Cache<T> { get(key: string): T | undefined; set(key: string, value: T): void; clear(): void }`; `createLruCache<T>(options: { max: number; ttlMs: number }): Cache<T>`; `interface AnalyzeDeps { github: GitHubClient; cache: Cache<RepoAnalysis> }`; `analyzeRepo(input: AnalyzeRequest, deps: AnalyzeDeps): Promise<RepoAnalysis>`; `MAX_CONTENT_FILES = 50`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/cache.test.ts
import { describe, expect, it } from 'bun:test';
import { createLruCache } from './cache';

describe('createLruCache', () => {
  it('stores and retrieves values', () => {
    const cache = createLruCache<number>({ max: 2, ttlMs: 1000 });
    cache.set('a', 1);
    expect(cache.get('a')).toBe(1);
    expect(cache.get('missing')).toBeUndefined();
  });
});
```

```ts
// server/services/analyze.test.ts
import { describe, expect, it } from 'bun:test';
import type { GitHubClient } from '@server/github/client';
import { createLruCache } from '@server/cache';
import { analyzeRepo } from './analyze';

function fakeGitHub(sha: string, treeCalls: { count: number }): GitHubClient {
  const items = [
    { path: 'package.json', type: 'blob' as const, sha: 'm' },
    { path: 'src/index.ts', type: 'blob' as const, sha: 'a' },
    { path: 'src/utils.ts', type: 'blob' as const, sha: 'b' },
  ];
  return {
    getRepo: async (owner, repo) => ({
      owner, repo, fullName: `${owner}/${repo}`, description: null, stars: 0,
      language: 'TypeScript', defaultBranch: 'main', sha, url: `https://github.com/${owner}/${repo}`,
    }),
    getTree: async () => { treeCalls.count += 1; return { items, truncated: false }; },
    getFile: async (_owner, _repo, path) =>
      path === 'package.json' ? JSON.stringify({ dependencies: { react: '19' } }) : 'export const x = 1;\n',
  };
}

describe('analyzeRepo', () => {
  it('returns a cached analysis for the same SHA without re-fetching the tree', async () => {
    const treeCalls = { count: 0 };
    const deps = { github: fakeGitHub('sha1', treeCalls), cache: createLruCache({ max: 10, ttlMs: 1000 }) };
    const first = await analyzeRepo({ owner: 'o', repo: 'r' }, deps);
    const second = await analyzeRepo({ owner: 'o', repo: 'r' }, deps);
    expect(first.meta.sha).toBe('sha1');
    expect(second.graph.nodes.length).toBe(first.graph.nodes.length);
    expect(treeCalls.count).toBe(1);
  });

  it('re-fetches when the SHA changes', async () => {
    const treeCalls = { count: 0 };
    const cache = createLruCache({ max: 10, ttlMs: 1000 });
    await analyzeRepo({ owner: 'o', repo: 'r' }, { github: fakeGitHub('sha1', treeCalls), cache });
    await analyzeRepo({ owner: 'o', repo: 'r' }, { github: fakeGitHub('sha2', treeCalls), cache });
    expect(treeCalls.count).toBe(2);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test server/cache.test.ts server/services/analyze.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement cache and analyze service**

`createLruCache` wraps `lru-cache` with `max` and `ttl`, exposing `get`, `set`, and `clear`.

`analyzeRepo`:
1. `const info = await deps.github.getRepo(input.owner, input.repo)`.
2. `const key = `${input.owner}/${input.repo}@${input.branch ?? info.sha}``.
3. Return `deps.cache.get(key)` when present.
4. `const ref = input.branch ?? info.defaultBranch`.
5. `const rawTree = await deps.github.getTree(input.owner, input.repo, ref)`.
6. `const { items, truncated } = selectTreeItems(rawTree.items)`; `const treeTruncated = rawTree.truncated || truncated`.
7. `const tree = annotateTree(buildTree(items))`; `const importantFiles = findImportantFiles(items)`.
8. Build `contentPaths`: every manifest path plus every important source path, deduplicated, sliced to `MAX_CONTENT_FILES`.
9. Fetch contents with `Promise.all` and collect into a `Map<string, string>`. A failed content fetch is skipped, not fatal.
10. `const dependencies = parseDependencies(files)`; `const imports = buildImportEdges(files, new Set(items.filter((i) => i.type === 'blob').map((i) => i.path)))`; `const complexity = new Map([...files].map(([path, content]) => [path, analyzeComplexity(path, content)]))`.
11. `const graph = buildGraph({ owner, repo, tree, dependencies, imports, complexity })`.
12. Assemble `RepoAnalysis` with `meta: info`, `tree`, `treeTruncated`, `dependencies`, `graph`, `importantFiles`, `totalFiles: items.filter((i) => i.type === 'blob').length`.
13. `deps.cache.set(key, analysis)` and return it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test server/cache.test.ts server/services/analyze.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add server/cache.ts server/cache.test.ts server/services/analyze.ts server/services/analyze.test.ts
git commit -m "feat: orchestrate repo analysis with an injectable cache"
```

---

## Task 8: File service

**Files:**
- Create: `server/services/file.ts`, `server/services/file.test.ts`

**Interfaces:**
- Consumes: `GitHubClient`; `FileContent` from `@shared/domain`; `MAX_FILE_CHARS = 50000`.
- Produces: `getFile(input: FileQuery, deps: { github: GitHubClient }): Promise<FileContent>`; `languageFromPath(path: string): string`.

- [ ] **Step 1: Write the failing test**

```ts
// server/services/file.test.ts
import { describe, expect, it } from 'bun:test';
import type { GitHubClient } from '@server/github/client';
import { getFile, languageFromPath } from './file';

const github: GitHubClient = {
  getRepo: async (owner, repo) => ({
    owner, repo, fullName: `${owner}/${repo}`, description: null, stars: 0,
    language: 'TypeScript', defaultBranch: 'main', sha: 'sha1', url: 'https://github.com/o/r',
  }),
  getTree: async () => ({ items: [], truncated: false }),
  getFile: async () => 'x'.repeat(60000),
};

describe('getFile', () => {
  it('truncates content at the cap', async () => {
    const result = await getFile({ owner: 'o', repo: 'r', path: 'src/index.ts' }, { github });
    expect(result.content).toHaveLength(50000);
    expect(result.truncated).toBe(true);
  });

  it('maps extensions to languages', () => {
    expect(languageFromPath('src/index.ts')).toBe('typescript');
    expect(languageFromPath('main.py')).toBe('python');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test server/services/file.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the file service**

`getFile` calls `getRepo` to resolve `defaultBranch` and `sha`, then `getFile` with `branch ?? defaultBranch`. It returns `{ path, content: raw.slice(0, MAX_FILE_CHARS), truncated: raw.length > MAX_FILE_CHARS, language: languageFromPath(path) }`.

`languageFromPath` maps `.ts/.tsx` -> `typescript`, `.js/.jsx` -> `javascript`, `.py` -> `python`, `.go` -> `go`, `.rs` -> `rust`, `.java` -> `java`, `.json` -> `json`, `.md` -> `markdown`, `.css` -> `css`, `.html` -> `html`, and everything else -> `plaintext`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test server/services/file.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add server/services/file.ts server/services/file.test.ts
git commit -m "feat: serve truncated file content"
```

---

## Task 9: HTTP app, routes, and error mapping

**Files:**
- Modify: `server/errors.ts`
- Create: `server/app.ts`, `server/app.test.ts`

**Interfaces:**
- Consumes: `analyzeRepo`, `getFile`, `Cache`, `GitHubClient`, `analyzeRequestSchema`, `fileQuerySchema`.
- Produces: `interface AppDeps { github: GitHubClient; cache: Cache<RepoAnalysis> }`; `createApp(deps: AppDeps): Hono`.

- [ ] **Step 1: Write the failing route tests**

```ts
// server/app.test.ts
import { describe, expect, it } from 'bun:test';
import type { GitHubClient } from '@server/github/client';
import { createLruCache } from '@server/cache';
import { createApp } from './app';
import { GitHubError } from './errors';

function appWith(github: GitHubClient) {
  return createApp({ github, cache: createLruCache({ max: 10, ttlMs: 1000 }) });
}

const okGitHub: GitHubClient = {
  getRepo: async (owner, repo) => ({
    owner, repo, fullName: `${owner}/${repo}`, description: null, stars: 0,
    language: 'TypeScript', defaultBranch: 'main', sha: 'sha1', url: 'https://github.com/o/r',
  }),
  getTree: async () => ({ items: [{ path: 'src/index.ts', type: 'blob', sha: 'a' }], truncated: false }),
  getFile: async () => 'export const x = 1;\n',
};

describe('createApp', () => {
  it('serves a health check', async () => {
    const res = await appWith(okGitHub).request('/api/health');
    expect(res.status).toBe(200);
  });

  it('analyzes a repo and returns JSON', async () => {
    const res = await appWith(okGitHub).request('/api/repo/analyze', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: 'o', repo: 'r' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ meta: { fullName: 'o/r' }, graph: { nodes: expect.any(Array) } });
  });

  it('rejects an invalid body with a typed error', async () => {
    const res = await appWith(okGitHub).request('/api/repo/analyze', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: '' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('maps a GitHub 404 to a sanitized 404', async () => {
    const github: GitHubClient = { ...okGitHub, getRepo: async () => { throw new GitHubError(404, 'REPO_NOT_FOUND', 'Repository not found or private'); } };
    const res = await appWith(github).request('/api/repo/analyze', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: 'o', repo: 'r' }),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'REPO_NOT_FOUND' } });
  });

  it('hides the message of an unexpected 500', async () => {
    const github: GitHubClient = { ...okGitHub, getRepo: async () => { throw new Error('secret stack'); } };
    const res = await appWith(github).request('/api/repo/analyze', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: 'o', repo: 'r' }),
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });

  it('rejects a traversal file path', async () => {
    const res = await appWith(okGitHub).request('/api/repo/file?owner=o&repo=r&path=../secret');
    expect(res.status).toBe(400);
  });

  it('sets security headers', async () => {
    const res = await appWith(okGitHub).request('/api/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test server/app.test.ts`
Expected: FAIL because `./app` does not exist.

- [ ] **Step 3: Implement the Hono app**

Create `createApp` with a security-headers middleware (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'self'`), a `bodyLimit` of 1 MB, and these routes:

- `GET /api/health` -> `{ ok: true }`.
- `POST /api/repo/analyze` -> `analyzeRequestSchema.safeParse(await c.req.json().catch(() => null))`; on failure throw `AppError(400, 'VALIDATION_ERROR', 'Invalid request')`; on success `c.json(await analyzeRepo(parsed.data, { github: deps.github, cache: deps.cache }))`.
- `GET /api/repo/file` -> `fileQuerySchema.safeParse(c.req.query())`; on failure 400; on success `c.json(await getFile(parsed.data, { github: deps.github }))`.
- `app.notFound` -> JSON 404 `{ error: { code: 'NOT_FOUND', message: 'Not found' } }` for `/api/*`.
- `app.onError` -> `const { status, body } = toErrorResponse(error); return c.json(body, status)`.

Add `AppError`, `GitHubError`, and `toErrorResponse` to `server/errors.ts` if not already complete.

- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test server/app.test.ts server/errors.test.ts`
Expected: PASS (10 tests).

- [ ] **Step 5: Commit**

```bash
git add server/app.ts server/app.test.ts server/errors.ts server/errors.test.ts
git commit -m "feat: add Hono API with validation and error mapping"
```

---

## Task 10: Server entry, static serving, and SPA fallback

**Files:**
- Create: `server/static.ts`, `server/static.test.ts`
- Create: `server/index.ts`, `scripts/dev.ts`
- Modify: `package.json` (`dev`, `dev:api`, `start`)

**Interfaces:**
- Consumes: `createApp`.
- Produces: `safeJoin(root: string, requestPath: string): string | null`; `serveStatic(root: string, pathname: string): Promise<Response | null>`.

- [ ] **Step 1: Write the failing static tests**

```ts
// server/static.test.ts
import { describe, expect, it } from 'bun:test';
import path from 'node:path';
import { safeJoin } from './static';

describe('safeJoin', () => {
  it('resolves a normal asset path', () => {
    expect(safeJoin('/app/dist', 'assets/app.js')).toBe(path.join('/app/dist', 'assets/app.js'));
  });

  it('rejects traversal, including percent-encoded traversal', () => {
    expect(safeJoin('/app/dist', '../secret')).toBeNull();
    expect(safeJoin('/app/dist', '%2e%2e/secret')).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test server/static.test.ts`
Expected: FAIL because `./static` does not exist.

- [ ] **Step 3: Implement static serving and the entry point**

`safeJoin` decodes the path with a `try/catch`, rejects absolute paths and decoded `..` segments, resolves against `root`, and returns `null` unless the resolved path is `root` or starts with `root + path.sep`.

`serveStatic` maps `/` to `index.html`, returns `Bun.file` for an existing file, and returns `Bun.file(path.join(root, 'index.html'))` for unknown non-API paths (SPA fallback). It returns `null` when the fallback file is missing.

`server/index.ts` creates the real client, the mock client, and `withMock`, then:

```ts
const app = createApp({ github, cache: createLruCache({ max: 200, ttlMs: 30 * 60 * 1000 }) });
Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  fetch: async (req) => {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return app.fetch(req);
    return (await serveStatic('dist', url.pathname)) ?? new Response('Not found', { status: 404 });
  },
});
```

`scripts/dev.ts` spawns `bun --watch server/index.ts` and `bunx --bun vite` with `Bun.spawn`, forwards output, and exits both on SIGINT.

- [ ] **Step 4: Run the test and typecheck**

Run: `bun test server/static.test.ts`
Expected: PASS (2 tests).

Run: `bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/static.ts server/static.test.ts server/index.ts scripts/dev.ts package.json
git commit -m "feat: serve the API and SPA from one Bun process"
```

---

## Task 11: Frontend scaffold, API client, and repo input parser

**Files:**
- Create: `index.html`, `src/main.tsx`, `src/app/providers.tsx`, `src/app/router.tsx`, `src/styles.css`
- Create: `src/lib/api.ts`, `src/lib/api.test.ts`
- Create: `src/lib/repo-input.ts`, `src/lib/repo-input.test.ts`
- Create: `src/lib/query-keys.ts`, `src/lib/query-keys.test.ts`

**Interfaces:**
- Consumes: `AnalyzeRequest`, `FileQuery`, `ApiErrorBody`, `RepoAnalysis`, `FileContent`.
- Produces: `class ApiError extends Error { status: number; code: string }`; `analyzeRepo(input: AnalyzeRequest, fetchImpl?: FetchLike): Promise<RepoAnalysis>`; `fetchFile(input: FileQuery, fetchImpl?: FetchLike): Promise<FileContent>`; `parseRepoInput(value: string): { owner: string; repo: string } | null`; `analyzeQueryKey(owner: string, repo: string, branch: string | null): readonly ['analyze', string, string, string]`; `fileQueryKey(owner: string, repo: string, branch: string | null, path: string): readonly ['file', string, string, string, string]`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/lib/repo-input.test.ts
import { describe, expect, it } from 'bun:test';
import { parseRepoInput } from './repo-input';

describe('parseRepoInput', () => {
  it('accepts owner/repo and GitHub URLs, with optional .git', () => {
    expect(parseRepoInput('mock/gitsdm')).toEqual({ owner: 'mock', repo: 'gitsdm' });
    expect(parseRepoInput('https://github.com/mock/gitsdm.git')).toEqual({ owner: 'mock', repo: 'gitsdm' });
  });

  it('rejects other hosts and malformed input', () => {
    expect(parseRepoInput('https://gitlab.com/a/b')).toBeNull();
    expect(parseRepoInput('not a repo')).toBeNull();
    expect(parseRepoInput('')).toBeNull();
  });
});
```

```ts
// src/lib/api.test.ts
import { describe, expect, it } from 'bun:test';
import { ApiError, analyzeRepo } from './api';

describe('analyzeRepo', () => {
  it('returns parsed analysis', async () => {
    const result = await analyzeRepo({ owner: 'o', repo: 'r' }, async () =>
      Response.json({ meta: { owner: 'o', repo: 'r' }, graph: { nodes: [], edges: [] } }));
    expect(result.meta.owner).toBe('o');
  });

  it('throws a typed ApiError for an error envelope', async () => {
    const failing = analyzeRepo({ owner: 'o', repo: 'r' }, async () =>
      Response.json({ error: { code: 'REPO_NOT_FOUND', message: 'missing' } }, { status: 404 }));
    await expect(failing).rejects.toMatchObject({ status: 404, code: 'REPO_NOT_FOUND' });
  });
});
```

```ts
// src/lib/query-keys.test.ts
import { describe, expect, it } from 'bun:test';
import { analyzeQueryKey, fileQueryKey } from './query-keys';

describe('query keys', () => {
  it('uses default when no branch is selected', () => {
    expect(analyzeQueryKey('o', 'r', null)).toEqual(['analyze', 'o', 'r', 'default']);
    expect(fileQueryKey('o', 'r', null, 'src/index.ts')).toEqual(['file', 'o', 'r', 'default', 'src/index.ts']);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/lib/repo-input.test.ts src/lib/api.test.ts src/lib/query-keys.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the frontend scaffold and libs**

Create `index.html` with `<div id="root">` and `/src/main.tsx`. Create `src/main.tsx` rendering `<StrictMode><Providers><Router /></Providers></StrictMode>`. Create `src/app/providers.tsx` with one `QueryClient` (`staleTime: 5 * 60 * 1000`, `retry: 1`) and `QueryClientProvider`. Create `src/app/router.tsx` with `BrowserRouter`, `/` -> `HomePage`, `/:owner/:repo` -> `RepoPage`, `*` -> a simple 404. Create `src/styles.css` with `@import "tailwindcss";`.

`parseRepoInput` trims, strips a trailing `.git`, accepts `owner/repo` with no protocol or a `https://github.com/owner/repo` URL, and returns `null` for other hosts or malformed input.

`api.ts` calls `fetchImpl('/api/repo/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })`, parses JSON, and throws `ApiError(status, body.error.code, body.error.message)` on non-2xx. `fetchFile` uses `URLSearchParams` for the query.

`query-keys.ts` returns the exact tuples from the Interfaces block.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/lib/repo-input.test.ts src/lib/api.test.ts src/lib/query-keys.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add index.html src/main.tsx src/app src/styles.css src/lib
git commit -m "feat: scaffold the SPA and typed API client"
```

---

## Task 12: Home page, repo page shell, and workspace store

**Files:**
- Create: `src/components/RepoInput.tsx`
- Create: `src/pages/HomePage.tsx`, `src/pages/RepoPage.tsx`
- Create: `src/hooks/useAnalyzeRepo.ts`, `src/hooks/useFile.ts`
- Create: `src/stores/workspace.ts`

**Interfaces:**
- Consumes: `parseRepoInput`, `analyzeRepo`, `fetchFile`, `analyzeQueryKey`, `fileQueryKey`.
- Produces: `RepoInput` component; `HomePage`, `RepoPage`; `useAnalyzeRepo(owner: string, repo: string, branch: string | null): UseQueryResult<RepoAnalysis>`; `useFile(owner: string, repo: string, branch: string | null, path: string | null): UseQueryResult<FileContent>`; `useWorkspaceStore` with `selectedPath: string | null`, `setSelectedPath(path: string | null): void`.

- [ ] **Step 1: Write the failing hook-key test**

```ts
// src/hooks/useAnalyzeRepo.test.ts
import { describe, expect, it } from 'bun:test';
import { analyzeQueryKey } from '@/lib/query-keys';

describe('analyze query key', () => {
  it('changes when the branch changes', () => {
    expect(analyzeQueryKey('o', 'r', 'main')).not.toEqual(analyzeQueryKey('o', 'r', 'dev'));
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test src/hooks/useAnalyzeRepo.test.ts`
Expected: FAIL because `@/lib/query-keys` is not resolvable or the test file path is missing.

- [ ] **Step 3: Implement the pages, hooks, and store**

`RepoInput` is a labeled form (`aria-label="Repository URL"`) with an Analyze button. On submit, it calls `parseRepoInput`; on success it navigates to `/${owner}/${repo}`; on failure it shows an inline error with `role="alert"`.

`HomePage` renders the heading, `RepoInput`, and a one-line explanation. `RepoPage` reads `useParams`, calls `useAnalyzeRepo(owner, repo, null)`, and renders:
- a header with `meta.fullName` and star count,
- loading text while `isLoading`,
- an error card with the `ApiError.message` on `isError`,
- otherwise a three-pane layout: graph area, `FileList`, `InspectorPanel` (both added in Task 14; render placeholders now).

`useAnalyzeRepo` wraps `useQuery({ queryKey: analyzeQueryKey(owner, repo, branch), queryFn: () => analyzeRepo({ owner, repo, branch: branch ?? undefined }), enabled: Boolean(owner && repo) })`. `useFile` is the same pattern with `fileQueryKey` and `fetchFile`, enabled only when `path` is non-null.

`workspace.ts` is a Zustand store with only `selectedPath` and `setSelectedPath`. No persistence in v1.

- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test src/hooks/useAnalyzeRepo.test.ts`
Expected: PASS (1 test).

- [ ] **Step 5: Commit**

```bash
git add src/components/RepoInput.tsx src/pages src/hooks src/stores
git commit -m "feat: add home input, repo shell, and workspace selection"
```

---

## Task 13: Graph view and filters

**Files:**
- Create: `src/features/graph/graph-data.ts`, `src/features/graph/graph-data.test.ts`
- Create: `src/features/graph/filters.ts`, `src/features/graph/filters.test.ts`
- Create: `src/features/graph/GraphView.tsx`
- Modify: `src/pages/RepoPage.tsx` (render `GraphView`)

**Interfaces:**
- Consumes: `GraphData`, `GraphNode`, `NodeType`, `EdgeType`.
- Produces: `interface RenderNode extends GraphNode { degree: number; color: string }`; `toRenderGraph(graph: GraphData): { nodes: RenderNode[]; links: { source: string; target: string }[] }`; `interface GraphFilters { types: ReadonlySet<NodeType>; extensions: ReadonlySet<string> }`; `filterGraph(graph: GraphData, filters: GraphFilters): GraphData`; `GraphView` component with props `{ graph: GraphData; onSelectPath: (path: string) => void }`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/features/graph/graph-data.test.ts
import { describe, expect, it } from 'bun:test';
import { toRenderGraph } from './graph-data';

describe('toRenderGraph', () => {
  it('computes degree and colors by type', () => {
    const graph = {
      nodes: [
        { id: 'repo:o/r', type: 'repo' as const, data: { label: 'o/r' } },
        { id: 'file:src/index.ts', type: 'file' as const, data: { label: 'index.ts', path: 'src/index.ts' } },
        { id: 'file:src/utils.ts', type: 'file' as const, data: { label: 'utils.ts', path: 'src/utils.ts' } },
      ],
      edges: [
        { id: 'contains:1', source: 'repo:o/r', target: 'file:src/index.ts', type: 'contains' as const },
        { id: 'imports:1', source: 'file:src/index.ts', target: 'file:src/utils.ts', type: 'imports' as const },
      ],
    };
    const render = toRenderGraph(graph);
    expect(render.nodes.find((n) => n.id === 'file:src/index.ts')?.degree).toBe(2);
    expect(render.nodes.find((n) => n.type === 'repo')?.color).not.toBe(
      render.nodes.find((n) => n.type === 'file')?.color,
    );
    expect(render.links).toHaveLength(2);
  });
});
```

```ts
// src/features/graph/filters.test.ts
import { describe, expect, it } from 'bun:test';
import { filterGraph } from './filters';

const graph = {
  nodes: [
    { id: 'repo:o/r', type: 'repo' as const, data: { label: 'o/r' } },
    { id: 'file:src/index.ts', type: 'file' as const, data: { label: 'index.ts', path: 'src/index.ts', extension: 'ts' } },
    { id: 'file:README.md', type: 'file' as const, data: { label: 'README.md', path: 'README.md', extension: 'md' } },
  ],
  edges: [
    { id: 'e1', source: 'repo:o/r', target: 'file:src/index.ts', type: 'contains' as const },
    { id: 'e2', source: 'repo:o/r', target: 'file:README.md', type: 'contains' as const },
  ],
};

describe('filterGraph', () => {
  it('keeps only selected node types and drops dangling edges', () => {
    const result = filterGraph(graph, { types: new Set(['file']), extensions: new Set(['ts']) });
    expect(result.nodes.map((n) => n.id)).toEqual(['file:src/index.ts']);
    expect(result.edges).toEqual([]);
  });

  it('keeps everything when filters are empty', () => {
    expect(filterGraph(graph, { types: new Set(), extensions: new Set() }).nodes).toHaveLength(3);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/features/graph/graph-data.test.ts src/features/graph/filters.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the graph modules and view**

`toRenderGraph` counts each node's incident edges, assigns a color from a small palette by node type, and maps edges to `{ source, target }` links.

`filterGraph` keeps a node when the `types` set is empty or contains its type, and for file nodes when the `extensions` set is empty or contains its extension. It keeps an edge only when both endpoints survive.

`GraphView` uses `ForceGraph2D` with `graphData={toRenderGraph(graph)}`, `nodeLabel="data.label"`, `onNodeClick` that calls `onSelectPath(node.data.path)` for file nodes, and a `data-testid="graph-status"` line showing `${nodes} nodes / ${edges} edges`. Add two checkboxes with `aria-label="Files only"` and `aria-label="TypeScript only"` that drive local filter state.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/features/graph/graph-data.test.ts src/features/graph/filters.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/features/graph src/pages/RepoPage.tsx
git commit -m "feat: render the dependency graph with type and extension filters"
```

---

## Task 14: File list and inspector

**Files:**
- Create: `src/features/explorer/flatten.ts`, `src/features/explorer/flatten.test.ts`, `src/features/explorer/FileList.tsx`
- Create: `src/features/inspector/highlight.ts`, `src/features/inspector/highlight.test.ts`, `src/features/inspector/InspectorPanel.tsx`
- Modify: `src/pages/RepoPage.tsx` (wire both panes)

**Interfaces:**
- Consumes: `TreeNode`, `useFile`, `useWorkspaceStore`.
- Produces: `interface FlatFile { path: string; name: string; fileClass?: FileClass }`; `flattenTree(tree: TreeNode[]): FlatFile[]`; `highlightCode(code: string, language: string): string`; `FileList` with props `{ tree: TreeNode[]; selectedPath: string | null; onSelect: (path: string) => void }`; `InspectorPanel` with props `{ owner: string; repo: string; branch: string | null; path: string | null }`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/features/explorer/flatten.test.ts
import { describe, expect, it } from 'bun:test';
import { flattenTree } from './flatten';

describe('flattenTree', () => {
  it('returns sorted file paths and ignores directories', () => {
    const files = flattenTree([
      { path: 'src', name: 'src', type: 'dir', children: [
        { path: 'src/index.ts', name: 'index.ts', type: 'file' },
        { path: 'src/utils.ts', name: 'utils.ts', type: 'file' },
      ] },
      { path: 'README.md', name: 'README.md', type: 'file' },
    ]);
    expect(files.map((f) => f.path)).toEqual(['README.md', 'src/index.ts', 'src/utils.ts']);
  });
});
```

```ts
// src/features/inspector/highlight.test.ts
import { describe, expect, it } from 'bun:test';
import { highlightCode } from './highlight';

describe('highlightCode', () => {
  it('highlights code and strips scripts', () => {
    const html = highlightCode('const x = 1;', 'typescript');
    expect(html).toContain('hljs');
    expect(highlightCode('<script>alert(1)</script>', 'typescript')).not.toContain('<script>');
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/features/explorer/flatten.test.ts src/features/inspector/highlight.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement the file list and inspector**

`flattenTree` walks directories, collects files, sorts by path, and preserves `fileClass`.

`FileList` renders a `<nav data-testid="file-list">` of buttons, one per file. The selected button gets `aria-current="true"` and `data-path={path}`. Clicking calls `onSelect`.

`highlightCode` calls `hljs.highlight(code, { language })` and returns `DOMPurify.sanitize(html, { USE_PROFILES: { html: true } })`.

`InspectorPanel` calls `useFile(owner, repo, branch, path)`. When `path` is null it shows "Select a file". When loading it shows "Loading…". When errored it shows a sanitized message. On success it renders `<pre data-testid="file-content"><code dangerouslySetInnerHTML={{ __html: highlightCode(content, language) }} /></pre>` plus a note when truncated.

Wire `FileList` and `InspectorPanel` into `RepoPage`: `selectedPath` comes from `useWorkspaceStore`, `onSelect` calls `setSelectedPath`, and the graph's `onSelectPath` uses the same setter.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/features/explorer/flatten.test.ts src/features/inspector/highlight.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/features/explorer src/features/inspector src/pages/RepoPage.tsx
git commit -m "feat: add keyboard-accessible file list and inspector"
```

---

## Task 15: Offline E2E, CI, and docs

**Files:**
- Create: `playwright.config.ts`, `e2e/home.e2e.ts`, `e2e/repo.e2e.ts`
- Create: `.github/workflows/ci.yml`
- Create: `README.md`, `AGENTS.md`

**Interfaces:**
- Consumes: everything.
- Produces: a running, verified MVP.

- [ ] **Step 1: Write the E2E specs**

```ts
// e2e/home.e2e.ts
import { expect, test } from '@playwright/test';

test('home opens the mock repo', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Repository URL').fill('mock/gitsdm');
  await page.getByRole('button', { name: 'Analyze' }).click();
  await expect(page).toHaveURL(/\/mock\/gitsdm$/);
});
```

```ts
// e2e/repo.e2e.ts
import { expect, test } from '@playwright/test';

test('graph renders and a file opens in the inspector', async ({ page }) => {
  await page.goto('/mock/gitsdm');
  await expect(page.getByTestId('graph-status')).toContainText('nodes');
  await page.getByTestId('file-list').getByText('src/index.ts').click();
  await expect(page.getByTestId('file-content')).toContainText('export');
});
```

- [ ] **Step 2: Run E2E to verify it fails**

Run: `bun run test:e2e`
Expected: FAIL because `playwright.config.ts` and the dev script do not exist yet.

- [ ] **Step 3: Add Playwright config, CI, and docs**

`playwright.config.ts`: `testDir: './e2e'`, `use: { baseURL: 'http://localhost:5173' }`, `webServer: { command: 'bun run dev', url: 'http://localhost:5173', reuseExistingServer: !process.env.CI, timeout: 120_000 }`.

`.github/workflows/ci.yml`: `on: [push, pull_request]`, `permissions: { contents: read }`, jobs `lint`, `typecheck`, `test`, `build`, `e2e`. Each job uses `actions/checkout@v7`, `oven-sh/setup-bun@v2` with `bun-version: 1.3.14`, `bun install --frozen-lockfile`, then the matching script. The `e2e` job runs `bunx playwright install chromium --with-deps` and `bun run test:e2e` with `CI: true`.

`README.md`: quick start (`bun install`, `bun dev`, open `http://localhost:5173`), the `mock/gitsdm` demo, `GITHUB_TOKEN` for rate limits, and the scripts table. `AGENTS.md`: state that the server is Hono on `Bun.serve`, list the real endpoints, the caps, the test commands, and the layout. Do not repeat the v3 claims.

- [ ] **Step 4: Run the full verification**

```bash
bun run lint
bun run typecheck
bun test
bun run build
bun run test:e2e
```

Expected: all five pass. `bun run build` writes `dist/`; the E2E suite runs offline against `mock/gitsdm`.

- [ ] **Step 5: Commit**

```bash
git add playwright.config.ts e2e .github/workflows/ci.yml README.md AGENTS.md
git commit -m "test: add offline E2E, CI gates, and rewrite docs"
```

---

## Self-Review Notes

- Spec coverage: contracts (Task 1), GitHub client (2), tree/classification (3), dependencies (4), imports/complexity (5), graph (6), cache/analyze (7), file (8), API (9), server (10), frontend shell (11-12), graph UI (13), inspector (14), E2E/CI/docs (15). Deferred features are explicitly out of scope in the spec.
- Type consistency: `RepoAnalysis`, `GraphData`, `TreeItem`, `TreeNode`, `Dependency`, `ImportEdge`, `Complexity`, `Cache<T>`, `GitHubClient`, `AppDeps` are defined once and referenced by the same names in later tasks.
- Review Focus coverage: truncation (3, 7), empty repo (6, 7), traversal (1, 8, 9, 10), GitHub errors (2, 9), branch/path encoding (1, 2, 11).
