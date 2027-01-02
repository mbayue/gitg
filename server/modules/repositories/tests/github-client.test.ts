import { describe, expect, it } from 'bun:test';
import {
  createOctokitGitHubClient,
  DEFAULT_GITHUB_TIMEOUT_MS,
  MAX_FILE_LIST_BYTES,
  MAX_MATCHING_REFS_BYTES,
  MAX_TARBALL_BYTES,
  type OctokitGitHubClientOptions,
} from '../github-client';

type FetchHandler = (url: string, init: RequestInit) => Response | Promise<Response>;

function createFetch(handler: FetchHandler): typeof fetch {
  const fetchImpl = async (input: unknown, init?: RequestInit): Promise<Response> =>
    handler(String(input), init ?? {});
  return fetchImpl as unknown as typeof fetch;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function errorResponse(
  status: number,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse({ message }, status, headers);
}

interface CapturedProblem {
  readonly status: number;
  readonly detail: string;
  readonly headers?: Readonly<Record<string, string>>;
}

async function captureProblem(promise: Promise<unknown>): Promise<CapturedProblem> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as {
      status?: unknown;
      detail?: unknown;
      headers?: CapturedProblem['headers'];
    };
    if (typeof candidate.status !== 'number') throw error;
    return {
      status: candidate.status,
      detail: typeof candidate.detail === 'string' ? candidate.detail : '',
      headers: candidate.headers,
    };
  }
  throw new Error('Expected the promise to reject with an ApiProblemError');
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const SHA = '0123456789abcdef0123456789abcdef01234567';

const REPOSITORY = {
  full_name: 'octo/hello',
  html_url: 'https://github.com/octo/hello',
  description: 'A sample repository',
  default_branch: 'trunk',
  private: false,
  stargazers_count: 42,
  forks_count: 7,
  language: 'TypeScript',
  topics: ['graph', 'code'],
  license: { spdx_id: 'MIT', name: 'MIT License' },
  created_at: '2020-01-01T00:00:00Z',
  updated_at: '2024-06-01T00:00:00Z',
};

function createClient(handler: FetchHandler, overrides: Partial<OctokitGitHubClientOptions> = {}) {
  return createOctokitGitHubClient({
    fetch: createFetch(handler),
    retryAfterBaseValue: 0,
    ...overrides,
  });
}

describe('createOctokitGitHubClient', () => {
  it('defaults the request timeout to 120 seconds', () => {
    expect(DEFAULT_GITHUB_TIMEOUT_MS).toBe(120_000);
  });

  it('normalizes repository metadata from repos.get', async () => {
    let requested = '';
    const client = createClient((url) => {
      requested = url;
      return jsonResponse(REPOSITORY);
    });

    const metadata = await client.getRepository('octo', 'hello');

    expect(requested).toContain('/repos/octo/hello');
    expect(metadata).toEqual({
      owner: 'octo',
      repo: 'hello',
      fullName: 'octo/hello',
      url: 'https://github.com/octo/hello',
      description: 'A sample repository',
      defaultBranch: 'trunk',
      private: false,
      stars: 42,
      forks: 7,
      language: 'TypeScript',
      topics: ['graph', 'code'],
      license: 'MIT',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2024-06-01T00:00:00Z',
    });
  });

  it('tolerates missing optional repository metadata', async () => {
    const client = createClient(() =>
      jsonResponse({ full_name: 'octo/hello', default_branch: 'main', private: true }),
    );

    const metadata = await client.getRepository('octo', 'hello');

    expect(metadata.description).toBeNull();
    expect(metadata.language).toBeNull();
    expect(metadata.license).toBeNull();
    expect(metadata.topics).toEqual([]);
    expect(metadata.stars).toBe(0);
    expect(metadata.forks).toBe(0);
    expect(metadata.private).toBe(true);
  });
});

describe('resolveRevision', () => {
  it('resolves a branch ref to an immutable commit SHA', async () => {
    const client = createClient((url) =>
      url.includes('/commits/') ? jsonResponse({ sha: SHA }) : jsonResponse(REPOSITORY),
    );

    await expect(client.resolveRevision('octo', 'hello', 'main')).resolves.toEqual({
      ref: 'main',
      sha: SHA,
      empty: false,
    });
  });

  it('resolves a tag ref to an immutable commit SHA', async () => {
    let commitUrl = '';
    const client = createClient((url) => {
      if (url.includes('/commits/')) {
        commitUrl = url;
        return jsonResponse({ sha: SHA });
      }
      return jsonResponse(REPOSITORY);
    });

    const revision = await client.resolveRevision('octo', 'hello', 'v1.2.3');

    expect(revision).toEqual({ ref: 'v1.2.3', sha: SHA, empty: false });
    expect(commitUrl).toContain('/commits/v1.2.3');
  });

  it('resolves a raw commit SHA ref', async () => {
    const client = createClient((url) =>
      url.includes('/commits/') ? jsonResponse({ sha: SHA }) : jsonResponse(REPOSITORY),
    );

    await expect(client.resolveRevision('octo', 'hello', SHA)).resolves.toEqual({
      ref: SHA,
      sha: SHA,
      empty: false,
    });
  });

  it('resolves the default branch when no ref is supplied', async () => {
    const seen: string[] = [];
    const client = createClient((url) => {
      seen.push(url);
      if (url.includes('/commits/')) return jsonResponse({ sha: SHA });
      return jsonResponse(REPOSITORY);
    });

    await expect(client.resolveRevision('octo', 'hello')).resolves.toEqual({
      ref: 'trunk',
      sha: SHA,
      empty: false,
    });
    expect(seen.some((url) => url.includes('/commits/trunk'))).toBe(true);
  });

  it('maps a 409 empty repository to an empty revision without retrying', async () => {
    let commitCalls = 0;
    const client = createClient((url) => {
      if (url.includes('/commits/')) {
        commitCalls += 1;
        return errorResponse(409, 'Git Repository is empty.');
      }
      return jsonResponse(REPOSITORY);
    });

    await expect(client.resolveRevision('octo', 'hello', 'main')).resolves.toEqual({
      ref: 'main',
      sha: null,
      empty: true,
    });
    expect(commitCalls).toBe(1);
  });

  it.each([404, 422])(
    'maps a getCommit %i to RFC 9457 404 without falling back to the default branch',
    async (status) => {
      let repoCalls = 0;
      const client = createClient((url) => {
        if (url.includes('/commits/')) return errorResponse(status, 'No commit found for ref');
        repoCalls += 1;
        return jsonResponse(REPOSITORY);
      });

      const problem = await captureProblem(client.resolveRevision('octo', 'hello', 'nope'));

      expect(problem.status).toBe(404);
      // The default branch must never be consulted as a silent fallback.
      expect(repoCalls).toBe(0);
    },
  );
});

describe('downloadTarball', () => {
  it('streams the archive body without parsing it and reports content length', async () => {
    const bytes = new TextEncoder().encode('pretend-tarball-bytes');
    const client = createClient(
      () =>
        new Response(bytes, {
          status: 200,
          headers: {
            'content-length': String(bytes.byteLength),
            'content-type': 'application/octet-stream',
          },
        }),
    );

    const download = await client.downloadTarball('octo', 'hello', 'main');

    expect(download.contentLength).toBe(bytes.byteLength);
    expect(new TextDecoder().decode(await readStream(download.stream))).toBe(
      'pretend-tarball-bytes',
    );
  });

  it('rejects and discards archives whose Content-Length exceeds the cap', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
      cancel() {
        cancelled = true;
      },
    });
    const client = createClient(
      () =>
        new Response(stream, {
          status: 200,
          headers: { 'content-length': String(MAX_TARBALL_BYTES + 1) },
        }),
    );

    const problem = await captureProblem(client.downloadTarball('octo', 'hello', 'main'));

    expect(problem.status).toBe(413);
    await Bun.sleep(10);
    expect(cancelled).toBe(true);
  });
});

describe('Octokit error mapping', () => {
  it('maps 401 to Unauthorized when a caller token is configured', async () => {
    const client = createClient(() => errorResponse(401, 'Bad credentials'), {
      token: 'caller-token',
    });
    const problem = await captureProblem(client.getRepository('octo', 'hello'));
    expect(problem.status).toBe(401);
  });

  it('maps upstream 401 to 502 Bad Gateway when no caller token is configured', async () => {
    const client = createClient(() => errorResponse(401, 'Bad credentials'));
    const problem = await captureProblem(client.getRepository('octo', 'hello'));
    expect(problem.status).toBe(502);
  });

  it('maps a true permission 403 to Forbidden', async () => {
    const client = createClient(() => errorResponse(403, 'Resource not accessible'));
    const problem = await captureProblem(client.getRepository('octo', 'hello'));
    expect(problem.status).toBe(403);
  });

  it('maps a secondary rate-limit 403 to 429 with Retry-After', async () => {
    let calls = 0;
    const client = createClient(() => {
      calls += 1;
      return errorResponse(403, 'You have exceeded a secondary rate limit', {
        'retry-after': '60',
      });
    });

    const problem = await captureProblem(client.getRepository('octo', 'hello'));

    expect(problem.status).toBe(429);
    expect(problem.headers?.['retry-after']).toBe('60');
    expect(calls).toBe(1);
  });

  it('maps a primary rate-limit 403 (remaining 0) to 429 with Retry-After', async () => {
    const resetEpoch = Math.floor(Date.now() / 1000) + 120;
    const client = createClient(() =>
      errorResponse(403, 'API rate limit exceeded', {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(resetEpoch),
      }),
    );

    const problem = await captureProblem(client.getRepository('octo', 'hello'));

    expect(problem.status).toBe(429);
    expect(Number(problem.headers?.['retry-after'])).toBeGreaterThan(0);
  });

  it('never retries a 429 rate limit and exposes Retry-After', async () => {
    let calls = 0;
    const client = createClient(() => {
      calls += 1;
      return errorResponse(429, 'API rate limit exceeded', { 'retry-after': '30' });
    });

    const problem = await captureProblem(client.getRepository('octo', 'hello'));

    expect(problem.status).toBe(429);
    expect(problem.headers?.['retry-after']).toBe('30');
    expect(calls).toBe(1);
  });

  it('maps 404 to Not Found', async () => {
    let calls = 0;
    const client = createClient(() => {
      calls += 1;
      return errorResponse(404, 'Not Found');
    });
    const problem = await captureProblem(client.getRepository('octo', 'hello'));
    expect(problem.status).toBe(404);
    expect(calls).toBe(1);
  });

  it('maps a network failure to 502', async () => {
    const client = createClient(() => {
      throw new TypeError('fetch failed');
    });
    const problem = await captureProblem(client.getRepository('octo', 'hello'));
    expect(problem.status).toBe(502);
  });

  it('maps an upstream 5xx to 502', async () => {
    const client = createClient(() => errorResponse(503, 'Service Unavailable'));
    const problem = await captureProblem(client.getRepository('octo', 'hello'));
    expect(problem.status).toBe(502);
  });

  it('maps a timeout to 504', async () => {
    const client = createClient(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          if (signal?.aborted) {
            reject(signal.reason);
            return;
          }
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      { timeoutMs: 20 },
    );

    const problem = await captureProblem(client.getRepository('octo', 'hello'));

    expect(problem.status).toBe(504);
  });

  it('never echoes the upstream body or token in the problem detail', async () => {
    const client = createClient(() =>
      errorResponse(401, 'Bad credentials: token ghp_SECRET_TOKEN_VALUE', {
        'x-secret': 'ghp_SECRET_TOKEN_VALUE',
      }),
    );

    const problem = await captureProblem(client.getRepository('octo', 'hello'));

    expect(problem.detail).not.toContain('ghp_SECRET_TOKEN_VALUE');
  });
});

describe('Octokit retry policy', () => {
  it('retries transient 5xx errors up to the configured budget', async () => {
    let calls = 0;
    const client = createClient(() => {
      calls += 1;
      return calls < 3 ? errorResponse(500, 'boom') : jsonResponse(REPOSITORY);
    });

    const metadata = await client.getRepository('octo', 'hello');

    expect(metadata.owner).toBe('octo');
    expect(calls).toBe(3);
  });

  it('retries a short (<= 5s) secondary rate limit and then succeeds', async () => {
    let calls = 0;
    const client = createClient(() => {
      calls += 1;
      return calls === 1
        ? errorResponse(403, 'You have exceeded a secondary rate limit', { 'retry-after': '2' })
        : jsonResponse(REPOSITORY);
    });

    const metadata = await client.getRepository('octo', 'hello');

    expect(metadata.owner).toBe('octo');
    expect(calls).toBe(2);
  });

  it('drops malformed non-numeric retry-after headers from upstream rate limits', async () => {
    const client = createClient(() =>
      errorResponse(429, 'rate limited', { 'retry-after': 'not-a-valid-header-value' }),
    );

    const problem = await captureProblem(client.getRepository('octo', 'hello'));

    expect(problem.status).toBe(429);
    expect(problem.headers?.['retry-after']).toBeUndefined();
  });
});

describe('createOctokitGitHubClient listRevisions', () => {
  it('lists branches and tags with the commit each stands for', async () => {
    const urls: string[] = [];
    const client = createClient((url) => {
      urls.push(url);
      return jsonResponse([{ name: 'release/1.0', commit: { sha: SHA } }]);
    });

    const expected = {
      items: [{ ref: 'release/1.0', sha: SHA, title: null, committedAt: null }],
      hasMore: false,
    };
    expect(await client.listRevisions('octo', 'hello', { kind: 'branch' })).toEqual(expected);
    expect(await client.listRevisions('octo', 'hello', { kind: 'tag' })).toEqual(expected);
    expect(urls[0]).toContain('/repos/octo/hello/branches?per_page=100');
    expect(urls[1]).toContain('/repos/octo/hello/tags?per_page=100');
  });

  it('searches names by their start and never mistakes an annotated tag for a commit', async () => {
    let requested = '';
    const client = createClient((url) => {
      requested = url;
      return jsonResponse([
        { ref: 'refs/tags/v1.0', object: { type: 'commit', sha: SHA } },
        { ref: 'refs/tags/v1.1', object: { type: 'tag', sha: 'f'.repeat(40) } },
      ]);
    });

    const list = await client.listRevisions('octo', 'hello', { kind: 'tag', startsWith: 'v1' });

    expect(decodeURIComponent(requested)).toContain('/git/matching-refs/tags/v1');
    expect(list.items.map(({ ref, sha }) => [ref, sha])).toEqual([
      ['v1.0', SHA],
      ['v1.1', null],
    ]);
  });

  it('searches inside a folder of names without asking for a path that ends in a slash', async () => {
    let requested = '';
    const client = createClient((url) => {
      requested = url;
      return jsonResponse(
        ['feature/door', 'features'].map((name) => ({
          ref: `refs/heads/${name}`,
          object: { type: 'commit', sha: SHA },
        })),
      );
    });

    const list = await client.listRevisions('octo', 'hello', {
      kind: 'branch',
      startsWith: 'feature/',
    });

    expect(decodeURIComponent(requested)).toEndWith('/git/matching-refs/heads/feature');
    expect(list.items.map(({ ref }) => ref)).toEqual(['feature/door']);
  });

  it('stops reading a search that matches too many names', async () => {
    const chunk = new TextEncoder().encode(' '.repeat(64 * 1024));
    let sent = 0;
    let isCancelled = false;
    const client = createClient(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              sent += chunk.byteLength;
              // Without a limit this would be read to its end.
              if (sent > 8 * MAX_MATCHING_REFS_BYTES) controller.close();
              else controller.enqueue(chunk);
            },
            cancel() {
              isCancelled = true;
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );

    expect(
      await client.listRevisions('octo', 'hello', { kind: 'branch', startsWith: 'a' }),
    ).toEqual({ items: [], hasMore: true });
    expect(isCancelled).toBe(true);
    expect(sent).toBeLessThan(2 * MAX_MATCHING_REFS_BYTES);
  });

  it('lists the newest commits by the first line of their message, without people', async () => {
    let requested = '';
    const client = createClient((url) => {
      requested = url;
      return jsonResponse([
        {
          sha: SHA,
          commit: {
            message: 'Fix the door\n\nIt was stuck.',
            author: { name: 'Ada', email: 'ada@example.test', date: '2024-01-01T00:00:00Z' },
            committer: { name: 'Ada', email: 'ada@example.test', date: '2024-01-02T00:00:00Z' },
          },
        },
      ]);
    });

    expect(
      await client.listRevisions('octo', 'hello', { kind: 'commit', from: 'feature/door' }),
    ).toEqual({
      items: [{ ref: SHA, sha: SHA, title: 'Fix the door', committedAt: '2024-01-02T00:00:00Z' }],
      hasMore: false,
    });
    expect(decodeURIComponent(requested)).toContain('sha=feature/door');
  });

  it('lists nothing for an empty repository, and says when the starting point is missing', async () => {
    const empty = createClient(() => errorResponse(409, 'Git Repository is empty.'));
    expect(await empty.listRevisions('octo', 'hello', { kind: 'commit', from: 'main' })).toEqual({
      items: [],
      hasMore: false,
    });

    const missing = createClient(() => errorResponse(404, 'Not Found'));
    await expect(
      missing.listRevisions('octo', 'hello', { kind: 'commit', from: 'gone' }),
    ).rejects.toMatchObject({
      status: 404,
      type: 'https://gitg.xyz/problems/revision-not-found',
    });
  });
});

describe('createOctokitGitHubClient findSplit', () => {
  const OTHER = 'f'.repeat(40);
  const comparison = (status: string) => ({
    status,
    base_commit: {
      sha: SHA,
      commit: {
        message: 'Fix the door\n\nIt was stuck.',
        committer: { date: '2024-01-02T00:00:00Z' },
      },
    },
    merge_base_commit: { sha: OTHER },
  });

  it('tells how two commits stand, without asking for the patches', async () => {
    for (const relation of ['identical', 'ahead', 'behind', 'diverged'] as const) {
      let requested = '';
      const client = createClient((url) => {
        requested = url;
        return jsonResponse(comparison(relation));
      });
      expect(await client.findSplit('octo', 'hello', SHA, OTHER)).toEqual({
        relation,
        sha: OTHER,
        title: 'Fix the door',
        committedAt: '2024-01-02T00:00:00Z',
      });
      const { pathname, searchParams } = new URL(requested);
      expect(decodeURIComponent(pathname)).toBe(`/repos/octo/hello/compare/${SHA}...${OTHER}`);
      expect(searchParams.get('page')).toBe('2');
      expect(searchParams.get('per_page')).toBe('1');
    }
  });

  it('calls two histories that share no commit unrelated', async () => {
    const client = createClient(() => errorResponse(404, 'No common ancestor'));
    expect(await client.findSplit('octo', 'hello', SHA, OTHER)).toEqual({
      relation: 'unrelated',
      sha: null,
      title: null,
      committedAt: null,
    });
  });

  it('does not pass on an answer that it cannot read', async () => {
    const client = createClient(() => jsonResponse(comparison('sideways')));
    expect(await captureProblem(client.findSplit('octo', 'hello', SHA, OTHER))).toMatchObject({
      status: 502,
    });
  });
});

describe('createOctokitGitHubClient getPullRequest', () => {
  const HEAD = 'f'.repeat(40);
  const answer = (change: Record<string, unknown> = {}) => ({
    number: 7,
    title: 'Open the door',
    state: 'open',
    draft: false,
    merged: false,
    base: { ref: 'main', label: 'octo:main', sha: SHA, repo: { id: 1 } },
    head: { ref: 'door', label: 'octo:door', sha: HEAD, repo: { id: 1 } },
    ...change,
  });
  const read = (change?: Record<string, unknown>) =>
    createClient(() => jsonResponse(answer(change))).getPullRequest('octo', 'hello', 7);

  it('reads the two commits and the branches', async () => {
    let requested = '';
    const client = createClient((url) => {
      requested = url;
      return jsonResponse(answer());
    });
    expect(await client.getPullRequest('octo', 'hello', 7)).toEqual({
      number: 7,
      title: 'Open the door',
      state: 'open',
      base: { ref: 'main', sha: SHA },
      head: { ref: 'door', sha: HEAD },
    });
    expect(new URL(requested).pathname).toBe('/repos/octo/hello/pulls/7');
  });

  it('tells a draft, a merged and a closed one apart', async () => {
    expect((await read({ draft: true })).state).toBe('draft');
    expect((await read({ state: 'closed', merged: true })).state).toBe('merged');
    expect((await read({ state: 'closed', draft: true })).state).toBe('closed');
  });

  it('names the owner of a fork, also when the fork is gone', async () => {
    for (const repo of [{ id: 2 }, null]) {
      const head = { ref: 'door', label: 'someone:door', sha: HEAD, repo };
      expect((await read({ head })).head).toEqual({ ref: 'someone:door', sha: HEAD });
    }
  });

  it('says that there is none, and does not pass on an answer that it cannot read', async () => {
    const missing = createClient(() => errorResponse(404, 'Not Found'));
    expect(await captureProblem(missing.getPullRequest('octo', 'hello', 7))).toMatchObject({
      status: 404,
      type: 'https://gitg.xyz/problems/pull-request-not-found',
    });
    expect(await captureProblem(read({ head: { sha: '../other' } }))).toMatchObject({
      status: 502,
    });
  });
});

describe('createOctokitGitHubClient listFiles', () => {
  const entry = (path: string, mode: string, type = 'blob') => ({ path, mode, type, sha: SHA });

  it('lists regular files by their blob SHA, and nothing else', async () => {
    let requested = '';
    const client = createClient((url) => {
      requested = url;
      return jsonResponse({
        tree: [
          entry('src', '040000', 'tree'),
          entry('src/a.ts', '100644'),
          entry('run.sh', '100755'),
          entry('link', '120000'),
          entry('vendored', '160000', 'commit'),
        ],
        truncated: false,
      });
    });
    expect(await client.listFiles('octo', 'hello', SHA)).toEqual({
      files: [
        { path: 'src/a.ts', blob: SHA },
        { path: 'run.sh', blob: SHA },
      ],
      isComplete: true,
    });
    expect(requested).toContain(`/git/trees/${SHA}?recursive=1`);
  });

  it('says when GitHub left files out', async () => {
    const client = createClient(() =>
      jsonResponse({ tree: [entry('a.ts', '100644')], truncated: true }),
    );
    expect(await client.listFiles('octo', 'hello', SHA)).toMatchObject({ isComplete: false });
  });

  it('marks a tree beyond the entry limit incomplete before mapping extra files', async () => {
    const tree = Array(100_000).fill({ type: 'tree' });
    tree.push(entry('extra.ts', '100644'));
    const client = createClient(() => jsonResponse({ tree, truncated: false }));
    expect(await client.listFiles('octo', 'hello', SHA)).toEqual({ files: [], isComplete: false });
  });

  it('stops reading a list that is too long', async () => {
    let sent = 0;
    let isCancelled = false;
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    const client = createClient(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              sent += chunk.byteLength;
              controller.enqueue(chunk);
            },
            cancel() {
              isCancelled = true;
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    expect(await captureProblem(client.listFiles('octo', 'hello', SHA))).toMatchObject({
      status: 502,
    });
    expect(isCancelled).toBe(true);
    // One chunk goes over the limit, and the stream has the next one ready.
    expect(sent).toBeLessThanOrEqual(MAX_FILE_LIST_BYTES + 2 * chunk.byteLength);
  });

  it('says when the commit is missing', async () => {
    const client = createClient(() => errorResponse(404, 'Not Found'));
    await expect(client.listFiles('octo', 'hello', SHA)).rejects.toMatchObject({
      status: 404,
      type: 'https://gitg.xyz/problems/revision-not-found',
    });
  });
});
