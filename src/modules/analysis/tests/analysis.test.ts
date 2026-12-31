import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { AnalysisView } from '@/api/contracts';
import {
  analysisQueryKey,
  analysisViewKind,
  failureExplanation,
  PROGRESS_STAGES,
  progressStageIndex,
  progressStageLabel,
  progressUpdate,
  reconnectMessage,
  runStartAnalysis,
  startFailure,
  startOutcome,
  terminalStatusForStage,
  unreconciledTerminalStatus,
  wantsTokenAgain,
} from '@/modules/analysis';
import { ApiError, NETWORK_PROBLEM } from '@/modules/api';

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
  it('lists only the work stages the server reports, in order', () => {
    expect([...PROGRESS_STAGES]).toEqual([
      'Fetching repository',
      'Parsing sources',
      'Building graph',
    ]);
  });

  it('maps every server stage onto the list without inventing progress', () => {
    expect(progressStageIndex('analysis.queued')).toBe(-1);
    expect(progressStageIndex('analysis.started')).toBe(-1);
    expect(progressStageIndex('repository.fetching')).toBe(0);
    expect(progressStageIndex('repository.parsing')).toBe(1);
    expect(progressStageIndex('graph.building')).toBe(2);
    expect(progressStageIndex('analysis.completed')).toBe(PROGRESS_STAGES.length);
    expect(progressStageIndex('something.unknown')).toBe(-1);
  });

  it('labels the status line for queued, starting and work stages', () => {
    expect(progressStageLabel('analysis.queued')).toBe('Queued');
    expect(progressStageLabel('analysis.started')).toBe('Starting');
    expect(progressStageLabel('repository.parsing')).toBe('Parsing sources');
    expect(progressStageLabel('something.unknown')).toBe('Working');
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

describe('start failures', () => {
  it('turns a missing or private repository into a private-access prompt', () => {
    const failure = startFailure(
      new ApiError(
        'https://gitg.xyz/problems/repository-not-found',
        404,
        'raw upstream text',
        null,
      ),
    );

    expect(failure.kind).toBe('private-access');
    expect(failure.message).toContain('token');
    expect(failure.message).not.toContain('raw upstream text');
  });

  it('turns a rejected token into the same private-access prompt', () => {
    expect(startFailure(new ApiError('about:blank', 401, 'raw', null)).kind).toBe('private-access');
    expect(startFailure(new ApiError('about:blank', 403, 'raw', null)).kind).toBe('private-access');
  });

  it('carries the Retry-After countdown for a rate limit', () => {
    const failure = startFailure(
      new ApiError(
        'https://gitg.xyz/problems/analyze-quota-exceeded',
        429,
        'Too many analyses from this network right now. Try again shortly.',
        42,
      ),
    );

    expect(failure).toEqual({
      kind: 'rate-limit',
      message: 'Too many analyses from this network right now. Try again shortly.',
      retryAfterSeconds: 42,
      source: 'quota',
    });
  });

  it('marks a rate limit that is not the analyze quota as upstream', () => {
    const failure = startFailure(new ApiError('about:blank', 429, 'slow down', null));
    expect(failure).toMatchObject({ kind: 'rate-limit', source: 'upstream' });
  });

  it('does not flip a queued analysis to running on the replayed queued event', () => {
    expect(progressUpdate({ stage: 'analysis.queued', progress: 0 })).toEqual({
      stage: 'analysis.queued',
      progress: 0,
    });
  });

  it('keeps a queue-full answer calm and temporary', () => {
    const failure = startFailure(
      new ApiError(
        'https://gitg.xyz/problems/analysis-queue-full',
        503,
        'The analysis queue is full. This is temporary; try again in a moment.',
        null,
      ),
    );

    expect(failure.kind).toBe('queue-full');
    expect(failure.message).toContain('temporary');
  });

  it('uses the calm client message for any other failure, never the raw detail', () => {
    const failure = startFailure(
      new ApiError(NETWORK_PROBLEM, 0, 'Could not reach the server.', null),
    );

    expect(failure).toEqual({ kind: 'other', message: 'Could not reach the server.' });
    expect(startFailure(new TypeError('upstream body')).message).not.toContain('upstream body');
  });
});

describe('failure and recovery copy', () => {
  it('explains a failed analysis in plain words without echoing its error code', () => {
    const timeout = failureExplanation('failed', 'ANALYSIS_TIMEOUT');

    expect(timeout).toContain('too long');
    expect(timeout).not.toContain('ANALYSIS_TIMEOUT');
    expect(failureExplanation('failed', 'SOMETHING_NEW')).toContain('stopped before it finished');
  });

  it('asks for the token again only when the stored one was lost', () => {
    expect(wantsTokenAgain('ANALYSIS_TOKEN_UNREADABLE')).toBe(true);
    expect(failureExplanation('failed', 'ANALYSIS_TOKEN_UNREADABLE')).toContain('token again');
    expect(wantsTokenAgain('ANALYSIS_TIMEOUT')).toBe(false);
    expect(wantsTokenAgain(null)).toBe(false);
  });

  it('reads a cancelled analysis as cancelled, not failed', () => {
    const cancelled = failureExplanation('cancelled', null);

    expect(cancelled).toContain('cancelled');
    expect(cancelled).not.toContain('failed');
  });

  it('names the upcoming reconnect attempt and says the analysis keeps running', () => {
    expect(reconnectMessage(2, 3)).toBe(
      'Reconnecting, attempt 2 of 3. The analysis keeps running in the background.',
    );
  });
});
