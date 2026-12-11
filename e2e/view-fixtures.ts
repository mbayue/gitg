import type { Page } from '@playwright/test';
import type { AnalysisView } from '@/api/contracts';

/**
 * Deterministic stored-analysis responses for the browser checks that need a
 * specific lifecycle state but no real work: a running analysis, a completed
 * summary, a failed analysis and the neutral unavailable page.
 *
 * The browser reads exactly the same wire shape the API sends; only the source
 * of the bytes is controlled. Real-API journeys live in their own files.
 */

export const FIXTURE_ANALYSIS_ID = 'f1f2f3f4-a1b2-4c3d-8e4f-5a6b7c8d9e0f';

const BASE: AnalysisView = {
  id: FIXTURE_ANALYSIS_ID,
  repository: { owner: 'fixture', repo: 'workspace', fullName: 'fixture/workspace' },
  commitSha: '3f9c1ae5b1a4c9d2e7f8a0b1c2d3e4f5a6b7c8d9',
  ref: 'main',
  status: 'completed',
  stage: 'analysis.completed',
  progress: 100,
  errorCode: null,
  truncated: false,
  counts: { files: 120, folders: 12, nodes: 80, edges: 140 },
  packages: [
    {
      ecosystem: 'npm',
      manager: 'bun',
      name: '@fixture/core',
      rootPath: 'packages/core',
      manifestPath: 'packages/core/package.json',
    },
    {
      ecosystem: 'npm',
      manager: 'bun',
      name: '@fixture/web',
      rootPath: 'apps/web',
      manifestPath: 'apps/web/package.json',
    },
  ],
  dependencies: [
    {
      ecosystem: 'npm',
      name: 'zod',
      kind: 'prod',
      manifestPath: 'packages/core/package.json',
      packageRootPath: 'packages/core',
    },
    {
      ecosystem: 'npm',
      name: 'react',
      kind: 'prod',
      manifestPath: 'apps/web/package.json',
      packageRootPath: 'apps/web',
    },
  ],
  diagnostics: [{ path: null, code: 'source_parse_partial', message: 'Parsed with recovery' }],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:02.000Z',
  startedAt: '2026-01-01T00:00:01.000Z',
  completedAt: '2026-01-01T00:00:02.000Z',
};

export function completedAnalysis(): AnalysisView {
  return { ...BASE };
}

export function runningAnalysis(): AnalysisView {
  return {
    ...BASE,
    status: 'running',
    stage: 'repository.parsing',
    progress: 30,
    counts: null,
    packages: null,
    dependencies: null,
    diagnostics: null,
    completedAt: null,
  };
}

export function failedAnalysis(): AnalysisView {
  return {
    ...BASE,
    status: 'failed',
    stage: 'analysis.failed',
    errorCode: 'ANALYSIS_TIMEOUT',
    counts: null,
    packages: null,
    dependencies: null,
    diagnostics: null,
  };
}

/** Serves one stored analysis (and an immediately-ending event stream) for this page. */
export async function stubAnalysis(page: Page, view: AnalysisView): Promise<void> {
  await page.route(`**/api/v1/analyses/${view.id}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: view, meta: { requestId: 'view-fixture' } }),
    }),
  );
  await page.route(`**/api/v1/analyses/${view.id}/events`, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body: '',
    }),
  );
}

/** Serves the neutral 404 both an unknown and an inaccessible analysis produce. */
export async function stubUnavailable(page: Page, analysisId = FIXTURE_ANALYSIS_ID): Promise<void> {
  await page.route(`**/api/v1/analyses/${analysisId}`, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'https://gitg.xyz/problems/analysis-not-found',
        title: 'Not Found',
        status: 404,
        detail: 'upstream-secret-body',
        instance: `/api/v1/analyses/${analysisId}`,
        requestId: 'view-fixture',
      }),
    }),
  );
}
