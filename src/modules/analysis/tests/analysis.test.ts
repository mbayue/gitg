import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { AnalysisView } from '@/api/contracts';
import {
  analysisQueryKey,
  analysisViewKind,
  PROGRESS_STAGES,
  progressStageIndex,
  progressUpdate,
  runStartAnalysis,
  startOutcome,
  terminalStatusForStage,
  unreconciledTerminalStatus,
} from '@/modules/analysis';
import { ApiError } from '@/modules/api';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function analysis(overrides: Partial<AnalysisView> = {}): AnalysisView {
  return {
    id: 'analysis-1',
    repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
    commitSha: '3f9c1ae5b1a4c9d2e7f8a0b1c2d3e4f5a6b7c8d9',
    ref: 'main',
    status: 'running',
    stage: 'analysis.started',
    progress: 5,
    errorCode: null,
    truncated: false,
    counts: null,
    packages: null,
    dependencies: null,
    diagnostics: null,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:01.000Z',
    startedAt: '2026-12-11T00:00:01.000Z',
    completedAt: null,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('start action', () => {
  it('maps a 200 to a completed outcome and its analysis id', () => {
    const outcome = startOutcome({
      kind: 'completed',
      response: {
        data: analysis({ status: 'completed', stage: 'analysis.completed', progress: 100 }),
        meta: { requestId: 'r' },
      },
    });

    expect(outcome).toEqual({ analysisId: 'analysis-1', status: 'completed' });
  });

  it('reads the status of a 202, because queuing can already have failed', () => {
    const outcome = startOutcome({
      kind: 'accepted',
      response: { data: { analysisId: 'analysis-2', status: 'failed' }, meta: { requestId: 'r' } },
    });

    expect(outcome).toEqual({ analysisId: 'analysis-2', status: 'failed' });
  });

  it('posts once and never retries a failed creation', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse(503, {
        type: 'https://gitg.xyz/problems/analysis-queue-full',
        title: 'Service Unavailable',
        status: 503,
        detail: 'upstream body',
        instance: '/api/v1/repositories/mock/gitg/analyze',
        requestId: 'r',
      });
    }) as unknown as typeof fetch;

    const error = await runStartAnalysis({ owner: 'mock', repo: 'gitg' }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(calls).toBe(1);
  });

  it('trims an empty ref away and sends the revision when present', async () => {
    const bodies: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return jsonResponse(202, {
        data: { analysisId: 'analysis-3', status: 'queued' },
        meta: { requestId: 'r' },
      });
    }) as unknown as typeof fetch;

    await runStartAnalysis({ owner: 'mock', repo: 'gitg', ref: '   ' });
    await runStartAnalysis({ owner: 'mock', repo: 'gitg', ref: ' develop ' });

    expect(bodies).toEqual(['{}', '{"ref":"develop"}']);
  });
});

describe('status to view mapping', () => {
  it('sends a 200 result straight to the summary', () => {
    expect(analysisViewKind('completed')).toBe('summary');
  });

  it('sends an accepted queued analysis to progress', () => {
    expect(analysisViewKind('queued')).toBe('progress');
    expect(analysisViewKind('running')).toBe('progress');
  });

  it('never shows an accepted failed analysis as progress', () => {
    expect(analysisViewKind('failed')).toBe('failed');
    expect(analysisViewKind('cancelled')).toBe('cancelled');
  });
});

describe('progress rules', () => {
  it('lists the six design stages in order', () => {
    expect(PROGRESS_STAGES).toHaveLength(6);
    expect(PROGRESS_STAGES[0]).toBe('Fetching archive');
    expect(PROGRESS_STAGES[5]).toBe('Saving result');
  });

  it('maps server stages onto the displayed list', () => {
    expect(progressStageIndex('analysis.queued')).toBe(0);
    expect(progressStageIndex('analysis.started')).toBe(0);
    expect(progressStageIndex('repository.fetching')).toBe(0);
    expect(progressStageIndex('repository.parsing')).toBe(2);
    expect(progressStageIndex('graph.building')).toBe(4);
    expect(progressStageIndex('analysis.completed')).toBe(5);
  });

  it('never turns a terminal event into a running update', () => {
    for (const stage of ['analysis.completed', 'analysis.failed', 'analysis.cancelled']) {
      expect(progressUpdate({ stage, progress: 100 })).toBeNull();
    }
  });

  it('never turns 100 percent into success without the stored analysis', () => {
    const update = progressUpdate({ stage: 'graph.building', progress: 100 });

    expect(update).toEqual({ status: 'running', stage: 'graph.building', progress: 100 });
    expect(terminalStatusForStage('graph.building')).toBeNull();
  });

  it('shows a stopped status when a terminal event cannot be reconciled', () => {
    expect(unreconciledTerminalStatus('analysis.failed')).toBe('failed');
    expect(unreconciledTerminalStatus('analysis.cancelled')).toBe('cancelled');
    expect(unreconciledTerminalStatus('analysis.completed')).toBeNull();
    expect(unreconciledTerminalStatus('repository.parsing')).toBeNull();
  });

  it('keys an analysis by its id and the credential epoch, never a token', () => {
    expect(analysisQueryKey('analysis-1', 7)).toEqual(['analysis', 'analysis-1', 7]);
  });
});
