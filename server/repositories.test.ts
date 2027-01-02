import { describe, expect, it } from 'bun:test';
import { createApp } from '@server/app';
import { parseEnv } from '@server/config/env';
import { createLogger } from '@server/lib/logger';
import {
  createHistoryService,
  type HistoryService,
  type RepositoryHistoryBody,
} from '@server/modules/history';
import {
  createRepositoryService,
  GITHUB_TOKEN_HEADER,
  type RepositoryChangesBody,
  type RepositoryPullBody,
  type RepositoryService,
} from '@server/modules/repositories';
import { captureLogs } from '@server/test-helpers';
import type { Logger } from 'pino';
import { pack } from 'tar-stream';

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://gitg:gitg@localhost:5432/gitg_test',
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'debug',
  RATE_LIMIT_MAX: '10000',
} as const;

const SECRET = 'test-hmac-secret-that-is-at-least-32-characters-long';
const SHA = '0123456789abcdef0123456789abcdef01234567';

const healthy = () =>
  Promise.resolve({ ok: true as const, database: 'ok' as const, pgvector: true });

interface TestAppOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly githubFetch?: typeof fetch;
  readonly repositoryService?: RepositoryService;
  readonly historyService?: HistoryService;
  readonly logger?: Logger;
}

function createTestApp(options: TestAppOptions = {}) {
  const env = parseEnv({ ...BASE_ENV, ...options.env });
  const logs = captureLogs();
  const logger =
    options.logger ?? createLogger({ level: env.LOG_LEVEL, destination: logs.destination });
  const app = createApp({
    env,
    logger,
    checkHealth: healthy,
    githubFetch: options.githubFetch,
    repositoryService: options.repositoryService,
    historyService: options.historyService,
  });

  return { app, env, logs };
}

function request(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${path}`, { headers });
}

// --- synthetic GitHub fixture -------------------------------------------------

type FileBody = string | Uint8Array;

interface FakeRepo {
  readonly private?: boolean;
  readonly sha?: string;
  readonly empty?: boolean;
  readonly defaultBranch?: string;
  readonly files?: Record<string, FileBody>;
  readonly metadataStatus?: number;
  readonly metadataBody?: string;
  readonly metadataHeaders?: Record<string, string>;
  readonly commitStatus?: number;
  readonly tarballStatus?: number;
  readonly tarballContentLength?: number;
  readonly tarballRaw?: Uint8Array;
  readonly tarballDelayMs?: number;
  readonly metadataDelayMs?: number;
  readonly commitDelayMs?: number;
  readonly networkFail?: boolean;
}

interface FakeGitHub {
  readonly fetch: typeof fetch;
  readonly tarballUrls: string[];
  readonly metadataUrls: string[];
  readonly commitUrls: string[];
  readonly authorizations: Array<string | null>;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function buildTar(entries: ReadonlyArray<{ name: string; body?: FileBody }>): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const archive = pack();
    const chunks: Uint8Array[] = [];
    archive.on('data', (chunk: unknown) => {
      if (chunk instanceof Uint8Array) chunks.push(chunk);
    });
    archive.on('end', () => resolve(concatChunks(chunks)));
    archive.on('error', reject);

    for (const entry of entries) {
      if (entry.body === undefined) archive.entry({ name: entry.name });
      else archive.entry({ name: entry.name }, entry.body);
    }
    archive.finalize();
  });
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const compressed = await new Response(
    source.pipeThrough(
      new CompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    ),
  ).arrayBuffer();
  return new Uint8Array(compressed);
}

function buildArchive(root: string, files: Record<string, FileBody>): Promise<Uint8Array> {
  const entries = Object.entries(files).map(([path, body]) => ({ name: `${root}/${path}`, body }));
  return buildTar(entries).then(gzip);
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function createFakeGitHub(repos: Record<string, FakeRepo>): FakeGitHub {
  const tarballUrls: string[] = [];
  const metadataUrls: string[] = [];
  const commitUrls: string[] = [];
  const authorizations: Array<string | null> = [];

  const fetchImpl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    authorizations.push(new Headers(init?.headers ?? {}).get('authorization'));

    const match = /\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url);
    if (match === null) throw new Error('unexpected request');

    const owner = match[1] ?? '';
    const repo = match[2] ?? '';
    const suffix = match[3] ?? '';
    const config = repos[`${owner}/${repo}`];
    if (config === undefined) return jsonResponse({ message: 'Not Found' }, 404);

    if (config.networkFail === true) throw new TypeError('fetch failed');

    const sha = config.sha ?? SHA;

    if (suffix.includes('/tarball/')) {
      tarballUrls.push(url);
      if (config.tarballDelayMs !== undefined) await Bun.sleep(config.tarballDelayMs);
      if (config.tarballStatus !== undefined) {
        return jsonResponse({ message: 'upstream tarball error' }, config.tarballStatus);
      }
      if (config.tarballRaw !== undefined) {
        return new Response(config.tarballRaw, {
          status: 200,
          headers: { 'content-length': String(config.tarballRaw.byteLength) },
        });
      }
      const archive = await buildArchive(`${owner}-${repo}-${sha}`, config.files ?? {});
      const contentLength = config.tarballContentLength ?? archive.byteLength;
      return new Response(archive, {
        status: 200,
        headers: { 'content-length': String(contentLength) },
      });
    }

    if (suffix.includes('/commits/')) {
      commitUrls.push(url);
      if (config.commitDelayMs !== undefined) await Bun.sleep(config.commitDelayMs);
      if (config.commitStatus !== undefined) {
        return jsonResponse({ message: 'upstream commit error' }, config.commitStatus);
      }
      if (config.empty === true) return jsonResponse({ message: 'Git Repository is empty.' }, 409);
      return jsonResponse({ sha });
    }

    metadataUrls.push(url);
    if (config.metadataDelayMs !== undefined) await Bun.sleep(config.metadataDelayMs);
    if (config.metadataStatus !== undefined) {
      return jsonResponse(
        { message: config.metadataBody ?? 'upstream error' },
        config.metadataStatus,
        config.metadataHeaders ?? {},
      );
    }
    return jsonResponse({
      full_name: `${owner}/${repo}`,
      html_url: `https://github.com/${owner}/${repo}`,
      description: 'test repository',
      default_branch: config.defaultBranch ?? 'main',
      private: config.private ?? false,
    });
  };

  return {
    fetch: fetchImpl as unknown as typeof fetch,
    tarballUrls,
    metadataUrls,
    commitUrls,
    authorizations,
  };
}

function tarballCallsFor(fake: FakeGitHub, repo: string): number {
  return fake.tarballUrls.filter((url) => url.includes(`/repos/octo/${repo}/tarball/`)).length;
}

// --- tests --------------------------------------------------------------------

describe('GET /api/v1/repositories/:owner/:repo/files (mock/gitg)', () => {
  const { app } = createTestApp();

  it('returns 200 tree mode for mock/gitg', async () => {
    const response = await app.handle(request('/api/v1/repositories/mock/gitg/files'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = (await response.json()) as {
      data: {
        mode: string;
        repository: { fullName: string; private: boolean };
        revision: { ref: string; sha: string | null };
        truncated: boolean;
        totalFiles: number;
        indexedFiles: number;
        importantFiles: string[];
        tree: unknown[];
      };
      meta: { requestId: string };
    };

    expect(body.data.mode).toBe('tree');
    expect(body.data.repository.fullName).toBe('mock/gitg');
    expect(body.data.revision.ref).toBe('main');
    expect(body.data.revision.sha).not.toBeNull();
    expect(body.data.truncated).toBe(false);
    expect(body.data.totalFiles).toBeGreaterThan(0);
    expect(body.data.totalFiles).toBe(body.data.indexedFiles);
    expect(body.data.importantFiles).toContain('package.json');
    expect(body.data.tree.length).toBeGreaterThan(0);
    expect(body.meta.requestId).toBe(response.headers.get('x-request-id') ?? '');
  });

  it('returns 200 file mode for mock/gitg', async () => {
    const response = await app.handle(
      request('/api/v1/repositories/mock/gitg/files?path=src/App.tsx'),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        mode: string;
        repository: { fullName: string };
        revision: { ref: string };
        file: {
          path: string;
          name: string;
          fileClass: string;
          language: string | null;
          content: string | null;
          omittedReason?: string;
        };
      };
    };

    expect(body.data.mode).toBe('file');
    expect(body.data.repository.fullName).toBe('mock/gitg');
    expect(body.data.revision.ref).toBe('main');
    expect(body.data.file.path).toBe('src/App.tsx');
    expect(body.data.file.name).toBe('App.tsx');
    expect(body.data.file.fileClass).toBe('entry');
    expect(body.data.file.language).toBe('TypeScript');
    expect(body.data.file.content).toContain('App');
    expect(body.data.file.omittedReason).toBeUndefined();
  });

  it('returns RFC 9457 404 for an unknown path', async () => {
    const response = await app.handle(
      request('/api/v1/repositories/mock/gitg/files?path=src/nope.ts'),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
  });

  it('returns RFC 9457 404 for an unknown ref', async () => {
    const response = await app.handle(
      request('/api/v1/repositories/mock/gitg/files?ref=no-such-ref'),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
  });
});

describe('GET /api/v1/repositories/:owner/:repo/files with injected fetch', () => {
  it('ingests a synthetic tarball in tree mode', async () => {
    const fake = createFakeGitHub({
      'octo/hello': {
        files: {
          'package.json': '{ "name": "hello" }',
          'src/index.ts': 'export const x = 1;\n',
          'docs/readme.md': '# hello\n',
        },
      },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/hello/files'));

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { mode: string; totalFiles: number; importantFiles: string[]; tree: unknown[] };
    };
    expect(body.data.mode).toBe('tree');
    expect(body.data.totalFiles).toBe(3);
    expect(body.data.importantFiles[0]).toBe('package.json');
    expect(body.data.tree.length).toBeGreaterThan(0);
    expect(tarballCallsFor(fake, 'hello')).toBe(1);
  });

  it('serves text, binary, and oversized files with correct content semantics', async () => {
    const fake = createFakeGitHub({
      'octo/content': {
        files: {
          'src/util.ts': 'export const util = true;\n',
          'image.bin': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
          'huge.txt': 'x'.repeat(600 * 1024),
        },
      },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const text = await app.handle(
      request('/api/v1/repositories/octo/content/files?path=src/util.ts'),
    );
    const textBody = (await text.json()) as {
      data: { file: { content: string | null; contentTruncated: boolean; omittedReason?: string } };
    };
    expect(text.status).toBe(200);
    expect(textBody.data.file.content).toBe('export const util = true;\n');
    expect(textBody.data.file.contentTruncated).toBe(false);
    expect(textBody.data.file.omittedReason).toBeUndefined();

    const binary = await app.handle(
      request('/api/v1/repositories/octo/content/files?path=image.bin'),
    );
    const binaryBody = (await binary.json()) as {
      data: { file: { isBinary: boolean; content: string | null; omittedReason?: string } };
    };
    expect(binary.status).toBe(200);
    expect(binaryBody.data.file.isBinary).toBe(true);
    expect(binaryBody.data.file.content).toBeNull();
    expect(binaryBody.data.file.omittedReason).toBe('binary');

    const huge = await app.handle(request('/api/v1/repositories/octo/content/files?path=huge.txt'));
    const hugeBody = (await huge.json()) as {
      data: { file: { content: string | null; contentTruncated: boolean; omittedReason?: string } };
    };
    expect(huge.status).toBe(200);
    expect(hugeBody.data.file.content).toBeNull();
    expect(hugeBody.data.file.contentTruncated).toBe(true);
    expect(hugeBody.data.file.omittedReason).toBe('too_large');
  });

  it('returns a clean empty 200 tree for an empty repository (upstream 409)', async () => {
    const fake = createFakeGitHub({ 'octo/empty': { empty: true } });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/empty/files'));

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { revision: { sha: null }; totalFiles: number; indexedFiles: number; tree: unknown[] };
    };
    expect(body.data.revision.sha).toBeNull();
    expect(body.data.totalFiles).toBe(0);
    expect(body.data.indexedFiles).toBe(0);
    expect(body.data.tree).toEqual([]);
    expect(fake.tarballUrls.length).toBe(0);
  });

  it('coalesces concurrent requests onto a single tarball download', async () => {
    const fake = createFakeGitHub({
      'octo/burst': { files: { 'a.txt': 'hello' }, tarballDelayMs: 25 },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const [first, second, file] = await Promise.all([
      app.handle(request('/api/v1/repositories/octo/burst/files')),
      app.handle(request('/api/v1/repositories/octo/burst/files')),
      app.handle(request('/api/v1/repositories/octo/burst/files?path=a.txt')),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(file.status).toBe(200);
    expect(tarballCallsFor(fake, 'burst')).toBe(1);
  });
});

describe('CORS and token hygiene', () => {
  it('allows the x-github-token header on CORS preflight for allowlisted origins', async () => {
    const { app } = createTestApp();

    const response = await app.handle(
      new Request('http://localhost/api/v1/repositories/mock/gitg/files', {
        method: 'OPTIONS',
        headers: {
          origin: 'http://allowed.test',
          'access-control-request-method': 'GET',
          'access-control-request-headers': GITHUB_TOKEN_HEADER,
        },
      }),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('http://allowed.test');
    const allowed = response.headers.get('access-control-allow-headers')?.toLowerCase() ?? '';
    expect(allowed).toContain(GITHUB_TOKEN_HEADER);
  });

  it('never logs or echoes the raw x-github-token on success or failure', async () => {
    const token = 'ghp_RAW_CALLER_TOKEN_SHOULD_NEVER_LEAK_123456';
    const fake = createFakeGitHub({
      'octo/hello': { files: { 'a.txt': 'hello' } },
      'octo/broken': { metadataStatus: 401 },
    });
    const { app, logs } = createTestApp({ githubFetch: fake.fetch });

    const success = await app.handle(
      request('/api/v1/repositories/octo/hello/files', { [GITHUB_TOKEN_HEADER]: token }),
    );
    expect(success.status).toBe(200);
    expect(await success.text()).not.toContain(token);

    const failure = await app.handle(
      request('/api/v1/repositories/octo/broken/files', { [GITHUB_TOKEN_HEADER]: token }),
    );
    expect(failure.status).toBe(401);
    const failureBody = await failure.text();
    expect(failureBody).not.toContain(token);

    expect(JSON.stringify(logs.entries())).not.toContain(token);
  });
});

describe('RFC 9457 parameter validation', () => {
  const { app } = createTestApp();

  async function expectBadRequest(path: string): Promise<void> {
    const response = await app.handle(request(path));
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    const body = (await response.json()) as { title: string; errors?: unknown[] };
    expect(body.title).toBe('Bad Request');
    expect(Array.isArray(body.errors)).toBe(true);
    expect(body.errors?.length).toBeGreaterThan(0);
  }

  it('rejects an invalid owner', async () => {
    await expectBadRequest('/api/v1/repositories/-bad-/gitg/files');
  });

  it('rejects an invalid repo name', async () => {
    await expectBadRequest('/api/v1/repositories/mock/invalid~name/files');
  });

  it('rejects an invalid ref', async () => {
    await expectBadRequest('/api/v1/repositories/mock/gitg/files?ref=has%20space');
  });

  it('rejects a traversal path', async () => {
    await expectBadRequest('/api/v1/repositories/mock/gitg/files?path=../etc/passwd');
  });
});

describe('sanitized upstream failures', () => {
  it('maps a rejected token to 401 without echoing the token', async () => {
    const rejectedToken = 'ghp_rejected_secret_token';
    const fake = createFakeGitHub({ 'octo/hello': { metadataStatus: 401 } });
    const { app, logs } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(
      request('/api/v1/repositories/octo/hello/files', { [GITHUB_TOKEN_HEADER]: rejectedToken }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    const raw = await response.text();
    expect(raw).not.toContain(rejectedToken);
    expect(JSON.stringify(logs.entries())).not.toContain(rejectedToken);
  });

  it('maps a permission denial to 403', async () => {
    const fake = createFakeGitHub({ 'octo/hello': { metadataStatus: 403 } });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/hello/files'));

    expect(response.status).toBe(403);
  });

  it('maps an unknown repository to 404', async () => {
    const fake = createFakeGitHub({});
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/missing/files'));

    expect(response.status).toBe(404);
  });

  it('maps an oversized archive to 413', async () => {
    const fake = createFakeGitHub({
      'octo/huge': { tarballContentLength: 100 * 1024 * 1024 + 1 },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/huge/files'));

    expect(response.status).toBe(413);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
  });

  it('maps a corrupt archive to 422', async () => {
    const fake = createFakeGitHub({
      'octo/corrupt': { tarballRaw: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/corrupt/files'));

    expect(response.status).toBe(422);
  });

  it('maps a zip-slip entry to 422', async () => {
    const traversal = await buildTar([
      { name: 'root/a.txt', body: 'ok' },
      { name: 'root/../evil.txt', body: 'x' },
    ]);
    const fake = createFakeGitHub({
      'octo/slip': { tarballRaw: await gzip(traversal) },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/slip/files'));

    expect(response.status).toBe(422);
  });

  it('maps a rate limit to 429 and forwards Retry-After', async () => {
    const fake = createFakeGitHub({
      'octo/limited': {
        metadataStatus: 429,
        metadataBody: 'rate limited',
        metadataHeaders: { 'retry-after': '60' },
      },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(request('/api/v1/repositories/octo/limited/files'));

    expect(response.status).toBe(429);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('retry-after')).toBe('60');
  });

  it('maps an unreachable GitHub to 502 without echoing the upstream body or token', async () => {
    const token = 'ghp_LEAK_ME_NOT_IN_502_BODY_000000';
    const fake = createFakeGitHub({
      'octo/down': { metadataStatus: 418, metadataBody: 'UPSTREAM_SECRET_BODY_MARKER' },
    });
    const { app, logs } = createTestApp({ githubFetch: fake.fetch });

    const response = await app.handle(
      request('/api/v1/repositories/octo/down/files', { [GITHUB_TOKEN_HEADER]: token }),
    );

    expect(response.status).toBe(502);
    const raw = await response.text();
    expect(raw).not.toContain('UPSTREAM_SECRET_BODY_MARKER');
    expect(raw).not.toContain(token);
    expect(raw).not.toContain('    at ');
    expect(JSON.stringify(logs.entries())).not.toContain(token);
  }, 20000);

  it('keeps metadata, ref resolution and download inside one timeout budget', async () => {
    const fake = createFakeGitHub({
      'octo/budget': {
        metadataDelayMs: 45,
        commitDelayMs: 45,
        tarballDelayMs: 45,
        files: { 'a.txt': 'hello' },
      },
    });
    const repositoryService = createRepositoryService({
      hmacSecret: SECRET,
      fetch: fake.fetch,
      timeoutMs: 100,
    });
    const { app } = createTestApp({ repositoryService });

    const response = await app.handle(request('/api/v1/repositories/octo/budget/files'));

    // A fresh timeout for the download phase would finish at ~135 ms.
    expect(response.status).toBe(504);
  }, 20_000);

  it('maps a GitHub timeout to 504', async () => {
    const aborting = (async (_input: unknown, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      })) as unknown as typeof fetch;

    const repositoryService = createRepositoryService({
      hmacSecret: SECRET,
      fetch: aborting,
      timeoutMs: 25,
    });
    const { app } = createTestApp({ repositoryService });

    const response = await app.handle(request('/api/v1/repositories/octo/slow/files'));

    expect(response.status).toBe(504);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
  }, 20000);
});

describe('private-repository isolation', () => {
  it('isolates private snapshots by HMAC(token) across token A, anonymous, and token B', async () => {
    const fake = createFakeGitHub({
      'octo/secret': { private: true, files: { 'a.txt': 'top secret' } },
    });
    const { app } = createTestApp({ githubFetch: fake.fetch });

    const first = await app.handle(
      request('/api/v1/repositories/octo/secret/files', { [GITHUB_TOKEN_HEADER]: 'token-a' }),
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect((first.headers.get('vary') ?? '').toLowerCase()).toContain('origin');
    expect((first.headers.get('vary') ?? '').toLowerCase()).toContain(GITHUB_TOKEN_HEADER);
    expect(tarballCallsFor(fake, 'secret')).toBe(1);

    const cached = await app.handle(
      request('/api/v1/repositories/octo/secret/files', { [GITHUB_TOKEN_HEADER]: 'token-a' }),
    );
    expect(cached.status).toBe(200);
    expect(tarballCallsFor(fake, 'secret')).toBe(1);

    const anonymous = await app.handle(request('/api/v1/repositories/octo/secret/files'));
    expect(anonymous.status).toBe(404);
    expect((anonymous.headers.get('vary') ?? '').toLowerCase()).toContain('origin');
    expect((anonymous.headers.get('vary') ?? '').toLowerCase()).toContain(GITHUB_TOKEN_HEADER);
    expect(tarballCallsFor(fake, 'secret')).toBe(1);

    const other = await app.handle(
      request('/api/v1/repositories/octo/secret/files', { [GITHUB_TOKEN_HEADER]: 'token-b' }),
    );
    expect(other.status).toBe(200);
    expect(tarballCallsFor(fake, 'secret')).toBe(2);

    const badToken = await app.handle(
      request('/api/v1/repositories/octo/secret/files?path=missing.txt', {
        [GITHUB_TOKEN_HEADER]: 'token-a',
      }),
    );
    expect(badToken.status).toBe(404);
    expect((badToken.headers.get('vary') ?? '').toLowerCase()).toContain('origin');
    expect((badToken.headers.get('vary') ?? '').toLowerCase()).toContain(GITHUB_TOKEN_HEADER);
    expect(badToken.headers.get('cache-control')).toBe('private, no-store');
  });

  it('hides a private repository from callers without a token even when a server token is set', async () => {
    const serverToken = 'server-token-value-should-not-leak';
    const fake = createFakeGitHub({
      'octo/secret': { private: true, files: { 'a.txt': 'top secret' } },
    });
    const { app, logs } = createTestApp({
      env: { GITHUB_TOKEN: serverToken },
      githubFetch: fake.fetch,
    });

    const response = await app.handle(request('/api/v1/repositories/octo/secret/files'));

    expect(response.status).toBe(404);
    const raw = await response.text();
    expect(raw).not.toContain(serverToken);
    expect(tarballCallsFor(fake, 'secret')).toBe(0);
    expect(JSON.stringify(logs.entries())).not.toContain(serverToken);
  });
});

describe('GET /api/v1/repositories/:owner/:repo/revisions', () => {
  interface RevisionsBody {
    data: { kind: string; defaultBranch: string; items: { ref: string; sha: string | null }[] };
  }

  const MAIN_SHA = 'd'.repeat(40);

  /** GitHub with one `Repository`: metadata, and whatever it lists. */
  function createListing(options: { readonly private?: boolean; readonly lists: unknown }) {
    const urls: string[] = [];
    const githubFetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (/\/commits\/main$/.test(url)) return jsonResponse({ sha: MAIN_SHA });
      if (!/\/repos\/octo\/hello$/.test(url)) return jsonResponse(options.lists);
      return new Headers(init?.headers).get('authorization')?.endsWith('wrong') === true
        ? jsonResponse({ message: 'Not Found' }, 404)
        : jsonResponse({ default_branch: 'main', private: options.private ?? false });
    }) as unknown as typeof fetch;
    return { urls, githubFetch };
  }

  it('lists the branches, tags and commits of mock/gitg', async () => {
    const { app } = createTestApp();
    const list = async (query: string): Promise<string[]> => {
      const response = await app.handle(
        request(`/api/v1/repositories/mock/gitg/revisions?${query}`),
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as RevisionsBody).data.items.map(({ ref }) => ref);
    };

    expect(await list('kind=branch')).toEqual(['main', 'develop']);
    expect(await list('kind=tag&startsWith=v0')).toEqual(['v0.9.0']);
    expect(await list('kind=commit&from=develop')).toHaveLength(3);
    expect(await list('kind=commit')).toHaveLength(2);
  });

  it('puts the default branch first, also when GitHub left it off the first page', async () => {
    const names = (...list: string[]) => list.map((name) => ({ name, commit: { sha: SHA } }));
    for (const lists of [names('a', 'main', 'z'), names('a', 'z')]) {
      const { app } = createTestApp({ githubFetch: createListing({ lists }).githubFetch });
      const response = await app.handle(
        request('/api/v1/repositories/octo/hello/revisions?kind=branch'),
      );
      const { items } = ((await response.json()) as RevisionsBody).data;
      expect(items.map(({ ref }) => ref)).toEqual(['main', 'a', 'z']);
      expect(items[0]?.sha).toBe(lists.length === 3 ? SHA : MAIN_SHA);
    }

    const full = names(...Array.from({ length: 100 }, (_, index) => `b${index}`));
    const { app } = createTestApp({ githubFetch: createListing({ lists: full }).githubFetch });
    const response = await app.handle(
      request('/api/v1/repositories/octo/hello/revisions?kind=branch'),
    );
    expect(((await response.json()) as RevisionsBody).data.items).toHaveLength(100);
  });

  it('hides a private repository without the right token, and never caches its names', async () => {
    const { urls, githubFetch } = createListing({
      private: true,
      lists: [{ name: 'secret-plan', commit: { sha: SHA } }],
    });
    const { app, logs } = createTestApp({ githubFetch, env: { GITHUB_TOKEN: 'server-token' } });
    const path = '/api/v1/repositories/octo/hello/revisions?kind=branch';

    const anonymous = await app.handle(request(path));
    expect(anonymous.status).toBe(404);
    expect(await anonymous.text()).not.toContain('secret-plan');
    expect(urls.every((url) => !url.includes('/branches'))).toBe(true);

    const wrong = await app.handle(request(path, { [GITHUB_TOKEN_HEADER]: 'wrong' }));
    expect(wrong.status).toBe(404);

    const right = await app.handle(request(path, { [GITHUB_TOKEN_HEADER]: 'right' }));
    expect(right.status).toBe(200);
    expect(right.headers.get('cache-control')).toBe('private, no-store');
    expect(right.headers.get('vary')?.toLowerCase()).toContain(GITHUB_TOKEN_HEADER);
    expect(JSON.stringify(logs.entries())).not.toContain('secret-plan');
  });

  it('rejects what is not a kind, a name or the start of one', async () => {
    const { app } = createTestApp();
    for (const query of [
      '',
      'kind=person',
      'kind=branch&startsWith=../x',
      'kind=branch&startsWith=/',
      'kind=branch&startsWith=a%0Ab',
      'kind=commit&from=a..b',
    ]) {
      const response = await app.handle(
        request(`/api/v1/repositories/mock/gitg/revisions?${query}`),
      );
      expect(response.status).toBe(400);
    }
  });

  it('names a missing revision as such, not as a missing repository', async () => {
    const { app } = createTestApp();
    for (const path of ['revisions?kind=commit&from=gone', 'files?ref=gone']) {
      const response = await app.handle(request(`/api/v1/repositories/mock/gitg/${path}`));
      expect(response.status).toBe(404);
      expect(((await response.json()) as { type: string }).type).toBe(
        'https://gitg.xyz/problems/revision-not-found',
      );
    }
  });
});

describe('GET /api/v1/repositories/:owner/:repo/changes', () => {
  const MAIN = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const FIRST = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';
  const SPLIT = 'c'.repeat(40);
  const BASE = 'd'.repeat(40);

  /** `octo/hello`, where `side` and `SHA` both went on after `SPLIT`. */
  function createHistory(options: { readonly private?: boolean } = {}) {
    const urls: string[] = [];
    const trees: Readonly<Record<string, readonly string[]>> = {
      [SPLIT]: ['kept.ts'],
      [BASE]: ['kept.ts', 'only-side.ts'],
      [SHA]: ['kept.ts', 'secret-plan.ts'],
    };
    const githubFetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (new Headers(init?.headers).get('authorization')?.endsWith('wrong') === true) {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      if (/\/repos\/octo\/hello$/.test(url)) {
        return jsonResponse({ default_branch: 'main', private: options.private ?? false });
      }
      if (url.includes('/compare/')) {
        return jsonResponse({
          status: 'diverged',
          base_commit: { commit: { message: 'Go aside', committer: { date: null } } },
          merge_base_commit: { sha: SPLIT },
        });
      }
      const sha = /\/git\/trees\/([0-9a-f]{40})/.exec(url)?.[1];
      if (sha === undefined) return jsonResponse({ sha: BASE });
      const tree = trees[sha]?.map((path) => ({ path, mode: '100644', type: 'blob', sha: path }));
      return jsonResponse({ tree, truncated: false });
    }) as unknown as typeof fetch;
    return { urls, githubFetch };
  }

  it('tells what is different at a commit, and does not analyze anything', async () => {
    const { app } = createTestApp();
    const response = await app.handle(
      request(`/api/v1/repositories/mock/gitg/changes?base=0a1b2c3&head=${MAIN}`),
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as RepositoryChangesBody).data).toEqual({
      relation: 'ahead',
      base: {
        sha: FIRST,
        title: 'Try a smaller fixture first',
        committedAt: '2024-04-01T00:00:00Z',
      },
      from: FIRST,
      head: MAIN,
      files: [
        { path: 'src/App.tsx', change: 'edited', from: null },
        { path: 'src/engine.rs', change: 'moved', from: 'src/old/engine.rs' },
        { path: 'src/lib/api.test.ts', change: 'new', from: null },
        { path: 'src/lib/legacy.ts', change: 'removed', from: null },
      ],
      isComplete: true,
    });
  });

  it('compares with where two branches split, so what only the other one has is not removed', async () => {
    const { app } = createTestApp({ githubFetch: createHistory().githubFetch });
    const response = await app.handle(
      request(`/api/v1/repositories/octo/hello/changes?base=side&head=${SHA}`),
    );
    expect(((await response.json()) as RepositoryChangesBody).data).toMatchObject({
      relation: 'diverged',
      base: { sha: BASE, title: 'Go aside', committedAt: null },
      from: SPLIT,
      files: [{ path: 'secret-plan.ts', change: 'new', from: null }],
    });
  });

  it('hides a private repository without the right token, and is never cached', async () => {
    const { urls, githubFetch } = createHistory({ private: true });
    const { app, logs } = createTestApp({ githubFetch, env: { GITHUB_TOKEN: 'server-token' } });
    const path = `/api/v1/repositories/octo/hello/changes?base=side&head=${SHA}`;

    const anonymous = await app.handle(request(path));
    expect(anonymous.status).toBe(404);
    expect(await anonymous.text()).not.toContain('secret-plan');
    expect(urls.every((url) => !/compare|trees|commits/.test(url))).toBe(true);

    const wrong = await app.handle(request(path, { [GITHUB_TOKEN_HEADER]: 'wrong' }));
    expect(wrong.status).toBe(404);
    expect(wrong.headers.get('cache-control')).toBe('private, no-store');
    expect(wrong.headers.get('vary')?.toLowerCase()).toContain(GITHUB_TOKEN_HEADER);

    const right = await app.handle(request(path, { [GITHUB_TOKEN_HEADER]: 'right' }));
    expect(right.status).toBe(200);
    expect(right.headers.get('cache-control')).toBe('private, no-store');
    expect(right.headers.get('vary')?.toLowerCase()).toContain(GITHUB_TOKEN_HEADER);
    expect(JSON.stringify(logs.entries())).not.toContain('secret-plan');
  });

  it('only takes a full commit SHA as the open commit, and names a missing revision', async () => {
    const { app } = createTestApp();
    for (const query of ['', `head=${MAIN}`, 'base=main&head=b1a2c3d', `base=a..b&head=${MAIN}`]) {
      const response = await app.handle(request(`/api/v1/repositories/mock/gitg/changes?${query}`));
      expect(response.status).toBe(400);
    }
    for (const query of [`base=gone&head=${MAIN}`, `base=main&head=${'9'.repeat(40)}`]) {
      const response = await app.handle(request(`/api/v1/repositories/mock/gitg/changes?${query}`));
      expect(response.status).toBe(404);
      expect(((await response.json()) as { type: string }).type).toBe(
        'https://gitg.xyz/problems/revision-not-found',
      );
    }
  });
});

describe('GET /api/v1/repositories/:owner/:repo/history', () => {
  const MAIN = 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const historyOf = (repository: string, query: string): string =>
    `/api/v1/repositories/${repository}/history${query}`;

  it('counts the commits of each file, and never shows an email address', async () => {
    const { app } = createTestApp();
    const response = await app.handle(request(historyOf('mock/gitg', `?head=${MAIN}`)));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('example.com>');
    expect(text).not.toMatch(/\w@\w/);
    const { data } = JSON.parse(text) as RepositoryHistoryBody;
    expect(data).toMatchObject({ head: MAIN, isComplete: true, commits: 7, people: 3 });
    const file = data.files.find(({ path }) => path === 'src/lib/api.ts');
    expect(file).toMatchObject({ commits: 3, people: 2 });
    expect(file?.latest.map((at) => data.latest[at]?.title)).toEqual([
      'Use <b>one</b> request & [no more](https://example.com)',
      'Read the address once',
      'Show an error when nothing loads',
    ]);
  });

  it('only takes a full commit SHA', async () => {
    const { app } = createTestApp();
    for (const query of ['', '?head=main', '?head=b1a2c3d', `?head=--${'a'.repeat(38)}`]) {
      const response = await app.handle(request(historyOf('mock/gitg', query)));
      expect(response.status).toBe(400);
    }
  });

  it('hides a private repository without the right token, and never stores the answer', async () => {
    // GitHub answers 404 for a private repository without a token that may read it.
    const githubFetch = (async (input: unknown, init?: RequestInit) => {
      const isRight = new Headers(init?.headers).get('authorization')?.endsWith('right') === true;
      if (!isRight) return jsonResponse({ message: 'Not Found' }, 404);
      return /\/repos\/octo\/hello$/.test(String(input))
        ? jsonResponse({ default_branch: 'main', private: true })
        : jsonResponse({ sha: SHA });
    }) as unknown as typeof fetch;
    let downloads = 0;
    const repositoryService = createRepositoryService({
      hmacSecret: SECRET,
      fetch: githubFetch,
    });
    const { app } = createTestApp({
      repositoryService,
      historyService: createHistoryService({
        repositoryService,
        hmacSecret: SECRET,
        // Nothing listens there, which is enough to see who gets as far as a download.
        remoteOf: () => {
          downloads += 1;
          return 'http://127.0.0.1:1/octo/hello.git';
        },
      }),
    });
    for (const [token, status] of [
      ['right', 502],
      ['wrong', 404],
      [undefined, 404],
    ] as const) {
      const response = await app.handle(
        request(
          historyOf('octo/hello', `?head=${SHA}`),
          token === undefined ? {} : { [GITHUB_TOKEN_HEADER]: token },
        ),
      );
      expect(response.status).toBe(status);
      if (token !== undefined) {
        expect(response.headers.get('cache-control')).toBe('private, no-store');
      }
      expect(response.headers.get('vary')?.toLowerCase()).toContain(GITHUB_TOKEN_HEADER);
      expect(downloads).toBe(1);
    }
  });

  it('ends the days with the commit that is open', async () => {
    const { app } = createTestApp();
    const head = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567';
    const response = await app.handle(request(historyOf('mock/gitg', `?head=${head}`)));
    expect(((await response.json()) as RepositoryHistoryBody).data).toMatchObject({
      until: '2024-04-01T00:00:00.000Z',
      commits: 1,
      latest: [{ sha: head, title: 'Try a smaller fixture first' }],
    });
  });
});

describe('GET /api/v1/repositories/:owner/:repo/pulls/:number', () => {
  const SPLIT = 'c'.repeat(40);
  const BASE = 'd'.repeat(40);

  /** Pull request 7 of `octo/hello`, whose base branch went on after `SPLIT`. */
  function createPulls(isPrivate: boolean) {
    const urls: string[] = [];
    const githubFetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (new Headers(init?.headers).get('authorization')?.endsWith('wrong') === true) {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      if (/\/repos\/octo\/hello$/.test(url)) {
        return jsonResponse({ default_branch: 'main', private: isPrivate });
      }
      if (url.includes('/compare/')) {
        return jsonResponse({
          status: 'diverged',
          base_commit: { commit: { message: 'Go on', committer: { date: null } } },
          merge_base_commit: { sha: SPLIT },
        });
      }
      if (!url.endsWith('/pulls/7')) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse({
        number: 7,
        title: 'The secret plan',
        state: 'open',
        base: { ref: 'main', sha: BASE, repo: { id: 1 } },
        head: { ref: 'plan', sha: SHA, repo: { id: 1 } },
      });
    }) as unknown as typeof fetch;
    return { urls, githubFetch };
  }

  it('names the newest commit, and the one where it left its base branch', async () => {
    const { app } = createTestApp({ githubFetch: createPulls(false).githubFetch });
    const response = await app.handle(request('/api/v1/repositories/octo/hello/pulls/7'));
    expect(response.status).toBe(200);
    expect(((await response.json()) as RepositoryPullBody).data).toEqual({
      number: 7,
      title: 'The secret plan',
      state: 'open',
      base: 'main',
      head: { ref: 'plan', sha: SHA },
      from: SPLIT,
    });
  });

  it('hides a private repository without the right token, and is never cached', async () => {
    const { urls, githubFetch } = createPulls(true);
    const { app, logs } = createTestApp({ githubFetch, env: { GITHUB_TOKEN: 'server-token' } });
    const path = '/api/v1/repositories/octo/hello/pulls/7';

    const anonymous = await app.handle(request(path));
    expect(anonymous.status).toBe(404);
    // It is the repository that is not there, and nothing is said about its pull requests.
    const { type, detail } = (await anonymous.json()) as { type: string; detail: string };
    expect(type).toBe('about:blank');
    expect(detail).not.toMatch(/pull request|secret plan/);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => !/pulls|compare/.test(url))).toBe(true);

    const wrong = await app.handle(request(path, { [GITHUB_TOKEN_HEADER]: 'wrong' }));
    expect(wrong.status).toBe(404);
    expect(wrong.headers.get('cache-control')).toBe('private, no-store');

    const right = await app.handle(request(path, { [GITHUB_TOKEN_HEADER]: 'right' }));
    expect(right.status).toBe(200);
    expect(right.headers.get('cache-control')).toBe('private, no-store');
    expect(right.headers.get('vary')?.toLowerCase()).toContain(GITHUB_TOKEN_HEADER);
    expect(JSON.stringify(logs.entries())).not.toContain('secret plan');
  });

  it('only takes a number, and says when there is no such pull request', async () => {
    const { app } = createTestApp();
    for (const number of ['0', 'abc', '1.5', '-1', '9999999999']) {
      const response = await app.handle(request(`/api/v1/repositories/mock/gitg/pulls/${number}`));
      expect(response.status).toBe(400);
    }
    const missing = await app.handle(request('/api/v1/repositories/mock/gitg/pulls/404'));
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { type: string }).type).toBe(
      'https://gitg.xyz/problems/pull-request-not-found',
    );
  });
});

describe('OpenAPI documentation', () => {
  it('documents the files route with 200 application/json and non-2xx problem+json', async () => {
    const { app } = createTestApp();

    const response = await app.handle(request('/openapi/json'));
    expect(response.status).toBe(200);

    const spec = (await response.json()) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
    };
    expect(spec.openapi).toMatch(/^3\.1\.\d+$/);

    const operation = spec.paths['/api/v1/repositories/{owner}/{repo}/files']?.get as
      | {
          parameters?: unknown;
          responses: Record<
            string,
            { description?: string; content: Record<string, { schema: unknown }> }
          >;
        }
      | undefined;
    expect(operation).toBeDefined();

    const responses = operation?.responses ?? {};
    const success = responses['200']?.content['application/json']?.schema;
    expect(success).toBeDefined();
    const serializedSuccess = JSON.stringify(success);
    expect(serializedSuccess).toContain('importantFiles');
    expect(serializedSuccess).toContain('fileClass');

    for (const status of ['400', '401', '403', '404', '413', '422', '429', '502', '504']) {
      const problemResponse = responses[status];
      expect(problemResponse).toBeDefined();
      const problemSchema = problemResponse?.content['application/problem+json']?.schema;
      expect(problemSchema).toBeDefined();
      expect(JSON.stringify(problemSchema)).toContain('requestId');
      expect(problemResponse?.content['application/json']).toBeUndefined();
    }
  });
});
