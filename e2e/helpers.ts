import { type APIRequestContext, expect } from '@playwright/test';
import { Client } from 'pg';
import type { AnalysisView } from '@/api/contracts';
import { resolveTestDatabaseUrl } from '../server/test-helpers';

/**
 * Shared browser-suite helpers. Every later M5 ticket reuses these instead of
 * writing its own polling loop or its own analysis fixtures.
 */

/**
 * For `test.use`: the design before Bloom, which stays behind `?bloom=off` until
 * ticket #97 removes it together with the specs that use this.
 */
export const BEFORE_BLOOM = {
  storageState: {
    cookies: [],
    origins: [
      {
        origin: `http://127.0.0.1:${process.env.E2E_PORT ?? 4173}`,
        localStorage: [{ name: 'gitg-bloom', value: 'off' }],
      },
    ],
  },
};

export interface StartAnalysisOptions {
  readonly owner?: string;
  readonly repo?: string;
  readonly ref?: string;
  readonly token?: string;
}

/**
 * Starts (or joins) an analysis through the real API and returns its id. A
 * `200` is an already completed analysis, a `202` an accepted one; both carry
 * the identity the address needs.
 */
export async function startAnalysis(
  request: APIRequestContext,
  options: StartAnalysisOptions = {},
): Promise<{ analysisId: string; status: AnalysisView['status'] }> {
  const owner = options.owner ?? 'mock';
  const repo = options.repo ?? 'gitg';
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token !== undefined) headers['x-github-token'] = options.token;

  const response = await request.post(`/api/v1/repositories/${owner}/${repo}/analyze`, {
    headers,
    data: options.ref === undefined ? {} : { ref: options.ref },
  });
  expect([200, 202]).toContain(response.status());

  const body = (await response.json()) as {
    data: { analysisId?: string; id?: string; status: AnalysisView['status'] };
  };
  const analysisId = body.data.analysisId ?? body.data.id;
  if (analysisId === undefined) throw new Error('the API did not return an analysis id');
  return { analysisId, status: body.data.status };
}

/**
 * Reads the stored analysis until it reaches a terminal status. Uses the real
 * API, so it proves the same thing the screen reads.
 */
export async function waitForAnalysis(
  request: APIRequestContext,
  analysisId: string,
  options: { readonly token?: string; readonly timeoutMs?: number } = {},
): Promise<AnalysisView> {
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers['x-github-token'] = options.token;

  let last: AnalysisView | undefined;
  while (Date.now() < deadline) {
    const response = await request.get(`/api/v1/analyses/${analysisId}`, {
      headers,
      timeout: Math.max(1, deadline - Date.now()),
    });
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { data: AnalysisView };
    last = body.data;
    if (last.status === 'completed' || last.status === 'failed' || last.status === 'cancelled') {
      return last;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 100);
    await promise;
  }

  throw new Error(
    `Analysis ${analysisId} did not settle within the timeout (last status: ${last?.status ?? 'unknown'}).`,
  );
}

/** Starts `mock/gitg` and waits for the completed `Analysis`. */
export async function analyzeMockRepository(request: APIRequestContext): Promise<AnalysisView> {
  const { analysisId } = await startAnalysis(request);
  const analysis = await waitForAnalysis(request, analysisId);
  expect(analysis.status).toBe('completed');
  return analysis;
}

/**
 * A finished analysis is served from cache, for every project that shares the
 * database. Clearing only `mock/gitg-slow` makes the next one start afresh without
 * touching rows other suites or a live analysis rely on.
 */
export async function forgetSlowRepository(): Promise<void> {
  const client = new Client({ connectionString: resolveTestDatabaseUrl() });
  try {
    await client.connect();
    await client.query(
      `DELETE FROM analyses
       WHERE status IN ('completed', 'failed', 'cancelled')
         AND repository_id IN (
           SELECT id FROM repositories WHERE owner = 'mock' AND name = 'gitg-slow'
         )`,
    );
  } catch {
    // A missing database is the harness's problem; the test then reports the
    // cache hit through its own assertions.
  } finally {
    await client.end().catch(() => undefined);
  }
}
