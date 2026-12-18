import { beforeEach, describe, expect, it } from 'bun:test';
import {
  ApiError,
  ASK_UNAVAILABLE_PROBLEM,
  ASK_UPSTREAM_FAILURE_PROBLEM,
  getAnalysis,
  getSavedRepository,
  listRepositories,
  NETWORK_PROBLEM,
  parseRetryAfterHeader,
  problemKind,
  problemMessage,
  startAnalysis,
} from '@/modules/api';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
});

function respondWith(status: number, body: unknown, headers: Record<string, string> = {}): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/problem+json', ...headers },
    })) as unknown as typeof fetch;
}

describe('problem mapping', () => {
  it('maps a known problem type to a calm, actionable sentence', () => {
    const message = problemMessage('https://gitg.xyz/problems/repository-not-found', 404);

    expect(message).toContain('not found');
    expect(message).toContain('token');
  });

  it('never echoes unknown server detail for an unmapped type', () => {
    const message = problemMessage('https://example.test/problems/mystery', 500);

    expect(message).not.toContain('mystery');
    expect(message.length).toBeGreaterThan(0);
  });

  it('falls back by status when the type is missing', () => {
    expect(problemMessage(undefined, 429)).toContain('Too many');
    expect(problemMessage(undefined, 503)).toContain('server');
    expect(problemMessage(undefined, 400)).toContain('could not be completed');
  });

  it('maps a transport failure to a network message and status 0', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const error = await getAnalysis('x').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe(NETWORK_PROBLEM);
    expect((error as ApiError).status).toBe(0);
    expect((error as ApiError).message).not.toContain('Failed to fetch');
  });

  it('carries Retry-After seconds and never the upstream detail', async () => {
    respondWith(
      429,
      {
        type: 'https://gitg.xyz/problems/analyze-quota-exceeded',
        title: 'Analyze Quota Exceeded',
        status: 429,
        detail: 'upstream-secret-body',
        instance: '/api/v1/repositories/o/r/analyze',
        requestId: 'req-1',
      },
      { 'retry-after': '42' },
    );

    const error = await startAnalysis({ owner: 'o', repo: 'r' }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).retryAfterSeconds).toBe(42);
    expect((error as ApiError).message).not.toContain('upstream-secret-body');
  });

  it('sends the token only as a header, never in the URL', async () => {
    const requests: Array<{ url: string; headers: Headers }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response(
        JSON.stringify({ data: [], meta: { requestId: 'r', nextCursor: null } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    await listRepositories({ token: 'ghp_header_only', limit: 3 });

    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.url).not.toContain('ghp_header_only');
    expect(request?.headers.get('x-github-token')).toBe('ghp_header_only');
  });

  it('requests saved=latest or the commit prefix in getSavedRepository and keeps tokens in headers', async () => {
    const requests: Array<{ url: string; headers: Headers }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              owner: 'acme',
              repo: 'app',
              fullName: 'acme/app',
              url: 'https://github.com/acme/app',
              description: null,
              defaultBranch: 'main',
              private: false,
              stars: 0,
              forks: 0,
              language: null,
              topics: [],
              license: null,
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
            latestAnalysis: null,
          },
          meta: { requestId: 'r' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    await getSavedRepository('acme', 'app', undefined);
    await getSavedRepository('acme', 'app', 'deadbee', { token: 'ghp_saved_only' });

    expect(requests[0]?.url).toBe('/api/v1/repositories/acme/app?saved=latest');
    expect(requests[1]?.url).toBe('/api/v1/repositories/acme/app?saved=deadbee');
    expect(requests[1]?.headers.get('x-github-token')).toBe('ghp_saved_only');
  });
});

describe('problem kinds', () => {
  it('classifies the stable problem types the screens act on', () => {
    expect(problemKind('https://gitg.xyz/problems/repository-not-found', 404)).toBe(
      'repository-not-found',
    );
    expect(problemKind('https://gitg.xyz/problems/analyze-quota-exceeded', 429)).toBe('rate-limit');
    expect(problemKind('https://gitg.xyz/problems/analysis-queue-full', 503)).toBe('queue-full');
    expect(problemKind('https://gitg.xyz/problems/event-stream-limit-exceeded', 429)).toBe(
      'stream-limit',
    );
    expect(problemKind('https://gitg.xyz/problems/private-analysis-unavailable', 503)).toBe(
      'private-disabled',
    );
    expect(problemKind('https://gitg.xyz/problems/commit-prefix-ambiguous', 409)).toBe(
      'commit-prefix-ambiguous',
    );
    expect(problemKind(NETWORK_PROBLEM, 0)).toBe('network');
  });

  it('classifies the Ask problems by type, not by their status', () => {
    expect(problemKind(ASK_UPSTREAM_FAILURE_PROBLEM, 502)).toBe('ask-upstream');
    expect(problemKind(ASK_UNAVAILABLE_PROBLEM, 503)).toBe('ask-unavailable');
    // Without the type, the same statuses are only an unknown server problem.
    expect(problemKind(undefined, 502)).toBe('unknown');
    expect(problemMessage(ASK_UPSTREAM_FAILURE_PROBLEM, 502)).toBe(
      'Ask could not finish that answer. Try the question again in a moment.',
    );
    expect(problemMessage(ASK_UNAVAILABLE_PROBLEM, 503)).toContain('Ask is not available');
  });

  it('falls back by status for an unknown type, without reading its text', () => {
    expect(problemKind(undefined, 404)).toBe('analysis-unavailable');
    expect(problemKind('https://example.test/problems/mystery', 429)).toBe('rate-limit');
    expect(problemKind('https://example.test/problems/mystery', 500)).toBe('unknown');
  });
});

describe('Retry-After', () => {
  it('reads seconds and HTTP dates and ignores rubbish', () => {
    const now = Date.parse('2026-12-11T00:00:00Z');

    expect(parseRetryAfterHeader('42', now)).toBe(42);
    expect(parseRetryAfterHeader('0', now)).toBe(0);
    expect(parseRetryAfterHeader('Fri, 11 Dec 2026 00:00:30 GMT', now)).toBe(30);
    expect(parseRetryAfterHeader('soon', now)).toBeNull();
    expect(parseRetryAfterHeader(null, now)).toBeNull();
  });
});

describe('problem message lookup', () => {
  it('treats a server-supplied type as data, never as an inherited member', () => {
    for (const hostile of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      const message = problemMessage(hostile, 500);
      expect(typeof message).toBe('string');
      expect(message).toBe('The server had a problem. Try again in a moment.');
    }
  });
});
