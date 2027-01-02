/**
 * Deterministic offline `GitHubClient` `Adapter` serving the `mock/gitg`
 * fixture. It packs a realistic multi-language repository into a `.tar.gz`
 * `ReadableStream` on demand (using `Bun.Archive` under a single
 * `<owner>-<repo>-<sha>/` root folder, exactly like a GitHub archive) and
 * returns honest RFC 9457 `404 Not Found` for unknown refs. It never
 * fabricates placeholder content and never touches the network.
 */

import { ApiProblemError } from '@server/lib/http/problem';
import type {
  CommitFiles,
  CommitSplit,
  GitHubClient,
  PullRequest,
  RepositoryMetadata,
  ResolvedRevision,
  RevisionList,
  RevisionListQuery,
  TarballDownload,
} from './github-client';
import { pullNotFound, revisionNotFound } from './github-errors';

export const MOCK_OWNER = 'mock';
export const MOCK_REPO = 'gitg';

/**
 * Deterministic lifecycle scenarios that are served *only* when the caller
 * opts in with the test-only `enableMockScenarios` option. They share the
 * `mock/gitg` fixture content, so `mock/gitg-slow` resolves and behaves like
 * the normal repository except for the injected failure or delay.
 */
const MOCK_SCENARIO_REPOS: ReadonlySet<string> = new Set([
  'gitg-flaky',
  'gitg-fail-3',
  'gitg-missing',
  'gitg-slow',
  'gitg-stuck',
]);

type MockScenario = 'normal' | 'flaky' | 'fail-3' | 'missing' | 'slow' | 'stuck';

/** Milliseconds `mock/gitg-slow` spends downloading, leaving room for a cancel. */
export const MOCK_SLOW_DOWNLOAD_MS = 2_500;

/** Upstream detail text the tests assert never reaches a response or a log. */
export const MOCK_UPSTREAM_MARKER = 'upstream-response-body';

/** Selects the mock `Adapter` for `mock/gitg` only, exactly as production always has. */
export function isMockRepository(owner: string, repo: string): boolean {
  return owner.toLowerCase() === MOCK_OWNER && repo.toLowerCase() === MOCK_REPO;
}

/** The test-only lifecycle repositories; never selected unless explicitly enabled. */
export function isMockScenarioRepository(owner: string, repo: string): boolean {
  return owner.toLowerCase() === MOCK_OWNER && MOCK_SCENARIO_REPOS.has(repo.toLowerCase());
}

function scenarioFor(repo: string): MockScenario {
  switch (repo.toLowerCase()) {
    case 'gitg-flaky':
      return 'flaky';
    case 'gitg-fail-3':
      return 'fail-3';
    case 'gitg-missing':
      return 'missing';
    case 'gitg-slow':
      return 'slow';
    case 'gitg-stuck':
      return 'stuck';
    default:
      return 'normal';
  }
}

export interface MockGitHubClientOptions {
  /** Serve the lifecycle scenarios; only the test wiring sets this. */
  readonly scenarios?: boolean;
}

const MAIN_SHA = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
/** The commit SHA `main` resolves to; tests build stale-job keys from it. */
export const MOCK_MAIN_SHA = MAIN_SHA;
const DEVELOP_SHA = 'f9e8d7c6b5a4938271605f4e3d2c1b0a99887766';
const FIRST_SHA = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';

const BRANCH_SHAS: Readonly<Record<string, string>> = {
  main: MAIN_SHA,
  develop: DEVELOP_SHA,
};

const TAGS: Readonly<Record<string, string>> = {
  'v1.0.0': MAIN_SHA,
  'v0.9.0': DEVELOP_SHA,
};

/** The history of `develop`, newest first; `main` is one commit behind it. */
export const MOCK_COMMITS: readonly {
  readonly sha: string;
  readonly title: string;
  readonly at: string;
}[] = [
  { sha: DEVELOP_SHA, title: 'Try an experimental API module', at: '2024-06-01T00:00:00Z' },
  { sha: MAIN_SHA, title: 'Start the multi-language fixture', at: '2024-05-01T00:00:00Z' },
  { sha: FIRST_SHA, title: 'Try a smaller fixture first', at: '2024-04-01T00:00:00Z' },
];

/** One pull request from a branch, and a merged one from a fork with a title that is no HTML. */
const PULLS: readonly PullRequest[] = [
  {
    number: 1,
    title: 'Try an experimental API module',
    state: 'open',
    base: { ref: 'main', sha: MAIN_SHA },
    head: { ref: 'develop', sha: DEVELOP_SHA },
  },
  {
    number: 2,
    title: 'Use <b>more</b> languages & [links](https://example.com)',
    state: 'merged',
    base: { ref: 'main', sha: FIRST_SHA },
    head: { ref: 'someone:more-languages', sha: MAIN_SHA },
  },
];

const MOCK_REPOSITORY: RepositoryMetadata = {
  owner: MOCK_OWNER,
  repo: MOCK_REPO,
  fullName: `${MOCK_OWNER}/${MOCK_REPO}`,
  url: `https://github.com/${MOCK_OWNER}/${MOCK_REPO}`,
  description: 'Deterministic multi-language fixture for offline gitg demos and tests.',
  defaultBranch: 'main',
  private: false,
  stars: 128,
  forks: 12,
  language: 'TypeScript',
  topics: ['graph', 'repository-intelligence', 'fixture'],
  license: 'MIT',
  createdAt: '2023-01-01T00:00:00Z',
  updatedAt: '2024-06-01T00:00:00Z',
};

const FIXTURE_FILES: Readonly<Record<string, string>> = {
  'package.json': `{
  "name": "gitg-mock",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "workspaces": ["apps/*", "packages/*"],
  "scripts": {
    "build": "tsc -b",
    "test": "bun test"
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "typescript": "^5.6.0"
  }
}
`,
  'tsconfig.json': `{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "baseUrl": ".",
    "paths": {
      "@app/*": ["src/*"],
      "@components/*": ["src/components/*"],
      "@lib/*": ["src/lib/*"]
    }
  },
  "include": ["src"]
}
`,
  'pnpm-workspace.yaml': `packages:
  - "apps/*"
  - "packages/*"
`,
  'Cargo.toml': `[package]
name = "gitg-mock-engine"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { version = "1", features = ["derive"] }
`,
  'pyproject.toml': `[project]
name = "gitg-mock-api"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = ["fastapi>=0.115", "pydantic>=2.9"]
`,
  'go.mod': `module github.com/mock/gitg

go 1.23

require github.com/go-chi/chi/v5 v5.1.0
`,
  'pom.xml': `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>gitg-mock-java</artifactId>
  <version>0.1.0</version>
  <properties>
    <maven.compiler.source>21</maven.compiler.source>
  </properties>
</project>
`,
  Dockerfile: `FROM oven/bun:1.4 AS base
WORKDIR /app
COPY package.json ./
RUN bun install
COPY . .
EXPOSE 3000
CMD ["bun", "run", "start"]
`,
  '.github/workflows/ci.yml': `name: CI

on:
  push:
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: bun install
      - run: bun test
`,
  'README.md': `# mock/gitg

A deterministic, multi-language fixture used for offline gitg demos and tests.
It exercises TypeScript/React, Python, Go, Rust, and Java classification.
`,
  'src/main.tsx': `import { createRoot } from 'react-dom/client';
import { App } from './App';

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<App />);
}
`,
  'src/App.tsx': `import { Button } from '@components/Button';
import { fetchRepository } from '@lib/api';

export function App() {
  return <Button label="Load" onClick={() => void fetchRepository('mock/gitg')} />;
}
`,
  'src/index.ts': `export { App } from './App';
export { fetchRepository } from './lib/api';
`,
  'src/components/Button.tsx': `export interface ButtonProps {
  readonly label: string;
  readonly onClick: () => void;
}

export function Button({ label, onClick }: ButtonProps) {
  return <button onClick={onClick}>{label}</button>;
}
`,
  'src/lib/api.ts': `export async function fetchRepository(fullName: string): Promise<unknown> {
  const response = await fetch('/api/v1/repositories/' + fullName + '/files');
  return response.json();
}
`,
  'src/lib/api.test.ts': `import { describe, expect, it } from 'bun:test';
import { fetchRepository } from './api';

describe('fetchRepository', () => {
  it('is a function', () => {
    expect(typeof fetchRepository).toBe('function');
  });
});
`,
  'services/api/main.py': `from fastapi import FastAPI

from .models import Repository

app = FastAPI()


@app.get("/repositories/{owner}/{repo}")
def get_repository(owner: str, repo: str) -> Repository:
    return Repository(owner=owner, repo=repo)
`,
  'services/api/models.py': `from pydantic import BaseModel


class Repository(BaseModel):
    owner: str
    repo: str
`,
  'services/api/test_main.py': `from fastapi.testclient import TestClient

from .main import app


def test_get_repository() -> None:
    client = TestClient(app)
    response = client.get("/repositories/mock/gitg")
    assert response.status_code == 200
`,
  'cmd/server/main.go': `package main

import (
	"fmt"
	"net/http"

	"github.com/go-chi/chi/v5"
)

func main() {
	router := chi.NewRouter()
	router.Get("/health", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "ok")
	})
	_ = http.ListenAndServe(":8080", router)
}
`,
  'internal/handler/handler.go': `package handler

import "net/http"

func Root(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}
`,
  'internal/handler/handler_test.go': `package handler

import (
	"net/http/httptest"
	"testing"
)

func TestRoot(t *testing.T) {
	recorder := httptest.NewRecorder()
	Root(recorder, httptest.NewRequest("GET", "/", nil))
	if recorder.Code != 200 {
		t.Fatalf("expected 200, got %d", recorder.Code)
	}
}
`,
  'src/lib.rs': `pub mod engine;

pub fn version() -> &'static str {
    "0.1.0"
}
`,
  'src/main.rs': `fn main() {
    println!("gitg mock engine {}", gitg_mock_engine::version());
}
`,
  'src/engine.rs': `pub fn analyze(input: &str) -> usize {
    input.lines().count()
}
`,
  'src/main/java/com/example/App.java': `package com.example;

public final class App {
    public static void main(String[] args) {
        System.out.println("gitg mock java app");
    }
}
`,
  'src/test/java/com/example/AppTest.java': `package com.example;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class AppTest {
    @Test
    void version() {
        assertEquals("0.1.0", "0.1.0");
    }
}
`,
  'assets/logo.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>
`,
};

const DEVELOP_FILES: Readonly<Record<string, string>> = {
  'services/api/experimental.py': `FEATURE_FLAG = "develop-only"


def is_enabled() -> bool:
    return True
`,
  'docs/develop.md': `# develop

Branch-specific documentation for the develop revision.
`,
};

/** `main` edited, added, moved and removed something since the first commit. */
function firstFiles(): Record<string, string> {
  const {
    'src/lib/api.test.ts': _test,
    'src/engine.rs': engine = '',
    ...files
  }: Record<string, string> = FIXTURE_FILES;
  return {
    ...files,
    'src/App.tsx': `export function App() {
  return <p>gitg</p>;
}
`,
    'src/old/engine.rs': engine,
    'src/lib/legacy.ts': `export const legacy = true;
`,
  };
}

function blobOf(content: string): string {
  const bytes = Buffer.from(content, 'utf8');
  return new Bun.CryptoHasher('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function fixtureFor(sha: string): Record<string, string> {
  if (sha === FIRST_SHA) return firstFiles();
  return sha === DEVELOP_SHA ? { ...FIXTURE_FILES, ...DEVELOP_FILES } : { ...FIXTURE_FILES };
}

function resolveSha(ref: string): string | null {
  const normalized = ref.trim();
  if (normalized.length === 0) return null;

  const lower = normalized.toLowerCase();
  for (const [branch, sha] of Object.entries(BRANCH_SHAS)) {
    if (branch === lower) return sha;
  }

  for (const [tag, sha] of Object.entries(TAGS)) {
    if (tag === normalized) return sha;
  }

  if (lower.length >= 7 && /^[0-9a-f]+$/.test(lower)) {
    for (const { sha } of MOCK_COMMITS) {
      if (sha.startsWith(lower)) return sha;
    }
  }

  return null;
}

function metadataFor(repo: string): RepositoryMetadata {
  const name = repo.toLowerCase();
  return {
    ...MOCK_REPOSITORY,
    repo: name,
    fullName: `${MOCK_OWNER}/${name}`,
    url: `https://github.com/${MOCK_OWNER}/${name}`,
  };
}

/**
 * Builds the deterministic `mock/gitg` `Adapter`. Known refs (`main`,
 * `develop`, `v1.0.0`, `v0.9.0`, and full commit SHAs) resolve; everything
 * else throws RFC 9457 `404 Not Found`. With `scenarios` enabled it also serves
 * the test-only lifecycle repositories; each client instance owns its own
 * download-attempt counter so state never leaks between services or processes.
 */
export function createMockGitHubClient(options: MockGitHubClientOptions = {}): GitHubClient {
  const serveScenarios = options.scenarios === true;
  const downloadAttempts = new Map<string, number>();

  function nextDownloadAttempt(repo: string): number {
    const key = repo.toLowerCase();
    const attempt = (downloadAttempts.get(key) ?? 0) + 1;
    downloadAttempts.set(key, attempt);
    return attempt;
  }

  return {
    getRepository(_owner: string, repo: string): Promise<RepositoryMetadata> {
      return Promise.resolve(metadataFor(repo));
    },

    resolveRevision(owner: string, repo: string, ref?: string): Promise<ResolvedRevision> {
      const target = (ref ?? '').trim() || MOCK_REPOSITORY.defaultBranch;
      const sha = resolveSha(target);
      if (sha === null) {
        return Promise.reject(revisionNotFound(owner, repo, target));
      }
      return Promise.resolve({ ref: target, sha, empty: false });
    },

    listRevisions(owner: string, repo: string, query: RevisionListQuery): Promise<RevisionList> {
      if (query.kind === 'commit') {
        const from = resolveSha(query.from);
        if (from === null) return Promise.reject(revisionNotFound(owner, repo, query.from));
        const items = MOCK_COMMITS.slice(MOCK_COMMITS.findIndex(({ sha }) => sha === from)).map(
          ({ sha, title, at }) => ({ ref: sha, sha, title, committedAt: at }),
        );
        return Promise.resolve({ items, hasMore: false });
      }
      const items = Object.entries(query.kind === 'branch' ? BRANCH_SHAS : TAGS)
        .filter(([name]) => name.startsWith(query.startsWith ?? ''))
        .map(([ref, sha]) => ({ ref, sha, title: null, committedAt: null }));
      return Promise.resolve({ items, hasMore: false });
    },

    getPullRequest(owner: string, repo: string, number: number): Promise<PullRequest> {
      const pull = PULLS.find((entry) => entry.number === number);
      return pull === undefined
        ? Promise.reject(pullNotFound(owner, repo, number))
        : Promise.resolve(pull);
    },

    findSplit(_owner: string, _repo: string, first: string, second: string): Promise<CommitSplit> {
      // The history is one line, so the older of the two is where they split.
      const from = MOCK_COMMITS.findIndex(({ sha }) => sha === first);
      const to = MOCK_COMMITS.findIndex(({ sha }) => sha === second);
      const base = MOCK_COMMITS[from];
      if (base === undefined || to === -1) {
        return Promise.resolve({
          relation: 'unrelated',
          sha: null,
          title: null,
          committedAt: null,
        });
      }
      return Promise.resolve({
        relation: from === to ? 'identical' : to < from ? 'ahead' : 'behind',
        sha: to < from ? first : second,
        title: base.title,
        committedAt: base.at,
      });
    },

    listFiles(owner: string, repo: string, ref: string): Promise<CommitFiles> {
      const sha = resolveSha(ref);
      if (sha === null) return Promise.reject(revisionNotFound(owner, repo, ref));
      const files = Object.entries(fixtureFor(sha)).map(([path, content]) => ({
        path,
        blob: blobOf(content),
      }));
      return Promise.resolve({ files, isComplete: true });
    },

    async downloadTarball(owner: string, repo: string, ref: string): Promise<TarballDownload> {
      const sha = resolveSha(ref);
      if (sha === null) {
        throw revisionNotFound(owner, repo, ref);
      }

      const scenario = serveScenarios ? scenarioFor(repo) : 'normal';
      if (scenario === 'missing') {
        throw new ApiProblemError(
          404,
          `${MOCK_UPSTREAM_MARKER}: repository archive is unavailable.`,
        );
      }
      if (scenario === 'stuck') {
        return new Promise<TarballDownload>(() => undefined);
      }

      const attempt = nextDownloadAttempt(repo);
      if (scenario === 'flaky' && attempt === 1) {
        throw new ApiProblemError(503, `${MOCK_UPSTREAM_MARKER}: transient archive failure.`);
      }
      if (scenario === 'fail-3' && attempt <= 3) {
        throw new ApiProblemError(503, `${MOCK_UPSTREAM_MARKER}: transient archive failure.`);
      }
      if (scenario === 'slow') {
        await Bun.sleep(MOCK_SLOW_DOWNLOAD_MS);
      }

      const root = `${MOCK_OWNER}-${repo}-${sha}`;
      const files: Record<string, string> = {};
      for (const [path, content] of Object.entries(fixtureFor(sha))) {
        files[`${root}/${path}`] = content;
      }

      const blob = await new Bun.Archive(files, { compress: 'gzip' }).blob();
      return { stream: blob.stream(), contentLength: blob.size };
    },
  };
}
