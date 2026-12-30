import { describe, expect, it } from 'bun:test';
import { pack } from 'tar-stream';
import {
  createRepositoryService,
  PRIVATE_SNAPSHOT_TTL_MS,
  PUBLIC_SNAPSHOT_TTL_MS,
  SNAPSHOT_CACHE_MAX_ENTRIES,
  SNAPSHOT_CACHE_MAX_ENTRY_BYTES,
  SNAPSHOT_CACHE_MAX_TOTAL_BYTES,
} from '../index';

const SECRET = 'test-hmac-secret-that-is-at-least-32-characters-long';
const SHA = '0123456789abcdef0123456789abcdef01234567';

type FileBody = string | Uint8Array;

interface FakeRepo {
  readonly private?: boolean;
  readonly sha?: string;
  readonly empty?: boolean;
  readonly defaultBranch?: string;
  readonly files?: Record<string, FileBody>;
  readonly metadataStatus?: number;
  readonly commitStatus?: number;
  readonly tarballFailures?: number;
  readonly tarballDelayMs?: number;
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

async function buildArchive(root: string, files: Record<string, FileBody>): Promise<Uint8Array> {
  const entries = Object.entries(files).map(([path, body]) => ({ name: `${root}/${path}`, body }));
  return gzip(await buildTar(entries));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createFakeGitHub(repos: Record<string, FakeRepo>): FakeGitHub {
  const tarballUrls: string[] = [];
  const metadataUrls: string[] = [];
  const commitUrls: string[] = [];
  const authorizations: Array<string | null> = [];
  const tarballAttempts = new Map<string, number>();

  const fetchImpl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const match = /\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url);
    if (match === null) throw new Error(`unexpected request: ${url}`);

    const owner = match[1] ?? '';
    const repo = match[2] ?? '';
    const suffix = match[3] ?? '';
    const key = `${owner}/${repo}`;
    const config = repos[key];
    if (config === undefined) return jsonResponse({ message: 'Not Found' }, 404);

    const sha = config.sha ?? SHA;
    authorizations.push(new Headers(init?.headers ?? {}).get('authorization'));

    if (suffix.includes('/tarball/')) {
      tarballUrls.push(url);
      const attempt = (tarballAttempts.get(key) ?? 0) + 1;
      tarballAttempts.set(key, attempt);
      if (config.tarballFailures !== undefined && attempt <= config.tarballFailures) {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      if (config.tarballDelayMs !== undefined) await Bun.sleep(config.tarballDelayMs);
      const archive = await buildArchive(`${owner}-${repo}-${sha}`, config.files ?? {});
      return new Response(archive, {
        status: 200,
        headers: { 'content-length': String(archive.byteLength) },
      });
    }

    if (suffix.includes('/commits/')) {
      commitUrls.push(url);
      if (config.commitStatus !== undefined) {
        return jsonResponse({ message: 'upstream error' }, config.commitStatus);
      }
      if (config.empty === true) return jsonResponse({ message: 'Git Repository is empty.' }, 409);
      return jsonResponse({ sha });
    }

    metadataUrls.push(url);
    if (config.metadataStatus !== undefined) {
      return jsonResponse({ message: 'upstream error' }, config.metadataStatus);
    }
    return jsonResponse({
      full_name: key,
      html_url: `https://github.com/${key}`,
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

interface CapturedProblem {
  readonly status: number;
  readonly detail: string;
}

async function captureProblem(promise: Promise<unknown>): Promise<CapturedProblem> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as { status?: unknown; detail?: unknown };
    if (typeof candidate.status !== 'number') throw error;
    return {
      status: candidate.status,
      detail: typeof candidate.detail === 'string' ? candidate.detail : '',
    };
  }
  throw new Error('Expected the promise to reject with an ApiProblemError');
}

function tarballCallsFor(fake: FakeGitHub, repo: string): number {
  return fake.tarballUrls.filter((url) => url.includes(`/repos/octo/${repo}/tarball/`)).length;
}

const forbiddenFetch = (() => {
  throw new Error('network access is forbidden in this test');
}) as unknown as typeof fetch;

describe('cache and TTL constants', () => {
  it('exposes the documented bounded-cache limits', () => {
    expect(SNAPSHOT_CACHE_MAX_ENTRIES).toBe(20);
    expect(SNAPSHOT_CACHE_MAX_TOTAL_BYTES).toBe(128 * 1024 * 1024);
    expect(SNAPSHOT_CACHE_MAX_ENTRY_BYTES).toBe(64 * 1024 * 1024);
    expect(PUBLIC_SNAPSHOT_TTL_MS).toBe(15 * 60 * 1000);
    expect(PRIVATE_SNAPSHOT_TTL_MS).toBe(5 * 60 * 1000);
  });
});

describe('createRepositoryService with the mock/gitg adapter', () => {
  const service = createRepositoryService({ hmacSecret: SECRET, fetch: forbiddenFetch });

  it('serves a full snapshot without touching the network', async () => {
    const snapshot = await service.getSnapshot({ owner: 'mock', repo: 'gitg' });

    expect(snapshot.repository.fullName).toBe('mock/gitg');
    expect(snapshot.repository.private).toBe(false);
    expect(snapshot.revision.ref).toBe('main');
    expect(snapshot.revision.sha).not.toBeNull();
    expect(snapshot.totalFiles).toBeGreaterThan(0);
    expect(snapshot.totalFiles).toBe(snapshot.indexedFiles);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.tree.length).toBeGreaterThan(0);
    expect(snapshot.importantFiles).toContain('package.json');

    const packageJson = snapshot.files.get('package.json');
    expect(packageJson).toBeDefined();
    expect(packageJson?.content).toContain('gitg-mock');
  });

  it('dispatches the mock adapter case-insensitively', async () => {
    const snapshot = await service.getSnapshot({ owner: 'MOCK', repo: 'GitG', ref: 'develop' });
    expect(snapshot.repository.fullName).toBe('mock/gitg');
    expect(snapshot.revision.sha).not.toBeNull();
  });

  it('serves single-file content from the mock snapshot', async () => {
    const result = await service.getFile({ owner: 'mock', repo: 'gitg', path: 'src/App.tsx' });

    expect(result.repository.fullName).toBe('mock/gitg');
    expect(result.revision.ref).toBe('main');
    expect(result.file.path).toBe('src/App.tsx');
    expect(result.file.name).toBe('App.tsx');
    expect(result.file.fileClass).toBe('entry');
    expect(result.file.isManifest).toBe(false);
    expect(result.file.language).toBe('TypeScript');
    expect(result.file.isBinary).toBe(false);
    expect(result.file.content).toContain('App');
    expect(result.file.omittedReason).toBeUndefined();
  });

  it('returns 404 for a missing mock file', async () => {
    const problem = await captureProblem(
      service.getFile({ owner: 'mock', repo: 'gitg', path: 'src/does-not-exist.ts' }),
    );
    expect(problem.status).toBe(404);
  });

  it('returns 404 for an unknown mock revision', async () => {
    const problem = await captureProblem(
      service.getSnapshot({ owner: 'mock', repo: 'gitg', ref: 'no-such-ref' }),
    );
    expect(problem.status).toBe(404);
  });

  it('rejects an unsafe path with 400 before any lookup', async () => {
    const problem = await captureProblem(
      service.getFile({ owner: 'mock', repo: 'gitg', path: '../etc/passwd' }),
    );
    expect(problem.status).toBe(400);
  });
});

describe('createRepositoryService with the Octokit adapter', () => {
  it('ingests a live-shaped repository through injected fetch', async () => {
    const fake = createFakeGitHub({
      'octo/hello': {
        files: {
          'package.json': '{ "name": "hello" }',
          'README.md': '# hello\n',
          'src/index.ts': 'export const x = 1;\n',
        },
      },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const snapshot = await service.getSnapshot({ owner: 'octo', repo: 'hello' });

    expect(snapshot.repository.fullName).toBe('octo/hello');
    expect(snapshot.repository.private).toBe(false);
    expect(snapshot.revision.ref).toBe('main');
    expect(snapshot.revision.sha).toBe(SHA);
    expect(snapshot.files.has('src/index.ts')).toBe(true);
    expect(snapshot.files.has('package.json')).toBe(true);
    expect(snapshot.importantFiles[0]).toBe('package.json');
    expect(tarballCallsFor(fake, 'hello')).toBe(1);
  });

  it('serves a follow-up file read from the resolved snapshot without re-downloading', async () => {
    const fake = createFakeGitHub({
      'octo/hello': { files: { 'src/util.ts': 'export const x = 1;\n' } },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    await service.getSnapshot({ owner: 'octo', repo: 'hello' });
    const result = await service.getFile({ owner: 'octo', repo: 'hello', path: 'src/util.ts' });

    expect(result.file.content).toBe('export const x = 1;\n');
    expect(result.file.fileClass).toBe('source');
    expect(result.file.language).toBe('TypeScript');
    expect(tarballCallsFor(fake, 'hello')).toBe(1);
  });

  it('explicitly resolves a requested ref', async () => {
    const fake = createFakeGitHub({
      'octo/hello': { files: { 'a.txt': 'x' }, defaultBranch: 'trunk' },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const snapshot = await service.getSnapshot({ owner: 'octo', repo: 'hello', ref: 'release' });

    expect(snapshot.revision.ref).toBe('release');
    expect(fake.commitUrls.some((url) => url.endsWith('/commits/release'))).toBe(true);
  });

  it('returns an empty snapshot for an empty repository without downloading', async () => {
    const fake = createFakeGitHub({ 'octo/empty': { empty: true } });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const snapshot = await service.getSnapshot({ owner: 'octo', repo: 'empty' });

    expect(snapshot.revision.ref).toBe('main');
    expect(snapshot.revision.sha).toBeNull();
    expect(snapshot.totalFiles).toBe(0);
    expect(snapshot.indexedFiles).toBe(0);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.tree).toEqual([]);
    expect(snapshot.importantFiles).toEqual([]);
    expect(snapshot.files.size).toBe(0);
    expect(fake.tarballUrls.length).toBe(0);

    const problem = await captureProblem(
      service.getFile({ owner: 'octo', repo: 'empty', path: 'README.md' }),
    );
    expect(problem.status).toBe(404);
    expect(fake.tarballUrls.length).toBe(0);
  });
});

describe('private-repository isolation', () => {
  it('hides a private repository from callers without a token even when a server token is configured', async () => {
    const fake = createFakeGitHub({
      'octo/secret': { private: true, files: { 'a.txt': 'top secret' } },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      serverToken: 'server-token-value',
      fetch: fake.fetch,
    });

    const problem = await captureProblem(service.getSnapshot({ owner: 'octo', repo: 'secret' }));

    expect(problem.status).toBe(404);
    expect(problem.detail).toBe('GitHub could not find repository "octo/secret".');
    expect(fake.commitUrls.length).toBe(0);
    expect(fake.tarballUrls.length).toBe(0);
  });

  it('authenticates exclusively with the caller token and never falls back to the server token', async () => {
    const fake = createFakeGitHub({
      'octo/secret': { private: true, files: { 'a.txt': 'top secret' } },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      serverToken: 'server-token-value',
      fetch: fake.fetch,
    });

    const snapshot = await service.getSnapshot({
      owner: 'octo',
      repo: 'secret',
      token: '  user-token-value  ',
    });

    expect(snapshot.files.has('a.txt')).toBe(true);
    expect(tarballCallsFor(fake, 'secret')).toBe(1);

    const auths = fake.authorizations.filter((value): value is string => value !== null);
    expect(auths.length).toBeGreaterThan(0);
    expect(auths.every((value) => value.includes('user-token-value'))).toBe(true);
    expect(auths.some((value) => value.includes('server-token-value'))).toBe(false);
  });

  it('isolates private snapshots by HMAC(token) and never serves them to unauthenticated callers', async () => {
    const fake = createFakeGitHub({
      'octo/secret': { private: true, files: { 'a.txt': 'top secret' } },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const first = await service.getSnapshot({ owner: 'octo', repo: 'secret', token: 'token-a' });
    expect(first.files.get('a.txt')?.content).toBe('top secret');
    expect(tarballCallsFor(fake, 'secret')).toBe(1);

    await service.getSnapshot({ owner: 'octo', repo: 'secret', token: 'token-a' });
    expect(tarballCallsFor(fake, 'secret')).toBe(1);

    await service.getSnapshot({ owner: 'octo', repo: 'secret', token: 'token-b' });
    expect(tarballCallsFor(fake, 'secret')).toBe(2);

    const anonymous = await captureProblem(service.getSnapshot({ owner: 'octo', repo: 'secret' }));
    expect(anonymous.status).toBe(404);
    expect(tarballCallsFor(fake, 'secret')).toBe(2);
  });

  it('never logs caller tokens or the HMAC secret', async () => {
    const logs: Array<Record<string, unknown>> = [];
    const fake = createFakeGitHub({
      'octo/secret': { private: true, files: { 'a.txt': 'x' } },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      fetch: fake.fetch,
      logger: {
        debug: (fields) => logs.push(fields),
        info: (fields) => logs.push(fields),
        warn: (fields) => logs.push(fields),
      },
    });

    await service.getSnapshot({ owner: 'octo', repo: 'secret', token: 'super-secret-token' });

    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain('super-secret-token');
    expect(serialized).not.toContain(SECRET);
  });
});

describe('file read log', () => {
  it('says where each file came from, and never names a private repository', async () => {
    const reads: Array<Record<string, unknown>> = [];
    const fake = createFakeGitHub({
      'octo/public': { files: { 'a.txt': 'a', 'b.txt': 'b' } },
      'octo/secret': { private: true, files: { 'a.txt': 'x' } },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      fetch: fake.fetch,
      logger: { debug: () => {}, info: (fields) => reads.push(fields), warn: () => {} },
    });

    await service.getFile({ owner: 'octo', repo: 'public', path: 'a.txt' });
    await service.getFile({ owner: 'octo', repo: 'public', path: 'b.txt' });
    await service.getFile({ owner: 'octo', repo: 'secret', path: 'a.txt', token: 'token-a' });

    expect(reads.map((read) => [read.source, read.private, read.repo])).toEqual([
      ['download', false, 'public'],
      ['memory', false, 'public'],
      ['download', true, undefined],
    ]);
    expect(JSON.stringify(reads.at(-1))).not.toContain('secret');
  });
});

describe('snapshot caching', () => {
  it('reuses a public snapshot across callers with different tokens', async () => {
    const fake = createFakeGitHub({ 'octo/public': { files: { 'a.txt': 'hello' } } });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const first = await service.getSnapshot({ owner: 'octo', repo: 'public' });
    const second = await service.getSnapshot({ owner: 'octo', repo: 'public', token: 'token-a' });
    const third = await service.getSnapshot({ owner: 'octo', repo: 'public', token: 'token-b' });

    expect(first.files.get('a.txt')?.content).toBe('hello');
    expect(second.files.get('a.txt')?.content).toBe('hello');
    expect(third.files.get('a.txt')?.content).toBe('hello');
    expect(tarballCallsFor(fake, 'public')).toBe(1);
  });

  it('expires public snapshots after the public TTL', async () => {
    let now = 1_000;
    const fake = createFakeGitHub({ 'octo/ttl': { files: { 'a.txt': 'hello' } } });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      fetch: fake.fetch,
      now: () => now,
      cache: { publicTtlMs: 1_000 },
    });

    await service.getSnapshot({ owner: 'octo', repo: 'ttl' });
    await service.getSnapshot({ owner: 'octo', repo: 'ttl' });
    expect(tarballCallsFor(fake, 'ttl')).toBe(1);

    now += 1_001;
    await service.getSnapshot({ owner: 'octo', repo: 'ttl' });
    expect(tarballCallsFor(fake, 'ttl')).toBe(2);
  });

  it('expires private snapshots after the private TTL', async () => {
    let now = 0;
    const fake = createFakeGitHub({
      'octo/private-ttl': { private: true, files: { 'a.txt': 'x' } },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      fetch: fake.fetch,
      now: () => now,
      cache: { privateTtlMs: 500 },
    });

    await service.getSnapshot({ owner: 'octo', repo: 'private-ttl', token: 'token-a' });
    await service.getSnapshot({ owner: 'octo', repo: 'private-ttl', token: 'token-a' });
    expect(tarballCallsFor(fake, 'private-ttl')).toBe(1);

    now += 501;
    await service.getSnapshot({ owner: 'octo', repo: 'private-ttl', token: 'token-a' });
    expect(tarballCallsFor(fake, 'private-ttl')).toBe(2);
  });

  it('serves oversized snapshots cleanly without caching or evicting unrelated entries', async () => {
    const fake = createFakeGitHub({
      'octo/small': { files: { 'a.txt': 'x' } },
      'octo/large': { files: { 'big.txt': 'x'.repeat(4096) } },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      fetch: fake.fetch,
      cache: { maxEntryBytes: 512 },
    });

    await service.getSnapshot({ owner: 'octo', repo: 'small' });
    expect(tarballCallsFor(fake, 'small')).toBe(1);

    const large = await service.getSnapshot({ owner: 'octo', repo: 'large' });
    expect(large.files.get('big.txt')?.size).toBe(4096);
    expect(tarballCallsFor(fake, 'large')).toBe(1);

    await service.getSnapshot({ owner: 'octo', repo: 'small' });
    expect(tarballCallsFor(fake, 'small')).toBe(1);

    const largeAgain = await service.getSnapshot({ owner: 'octo', repo: 'large' });
    expect(largeAgain.files.get('big.txt')?.size).toBe(4096);
    expect(tarballCallsFor(fake, 'large')).toBe(2);
  });
});

describe('single-flight coalescing', () => {
  it('coalesces concurrent uncached requests onto a single tarball download', async () => {
    const fake = createFakeGitHub({
      'octo/burst': {
        files: { 'a.txt': 'hello', 'src/index.ts': 'export {};' },
        tarballDelayMs: 25,
      },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const [first, second, file] = await Promise.all([
      service.getSnapshot({ owner: 'octo', repo: 'burst' }),
      service.getSnapshot({ owner: 'octo', repo: 'burst' }),
      service.getFile({ owner: 'octo', repo: 'burst', path: 'src/index.ts' }),
    ]);

    expect(tarballCallsFor(fake, 'burst')).toBe(1);
    expect(first.files.get('a.txt')?.content).toBe('hello');
    expect(second.files.get('a.txt')?.content).toBe('hello');
    expect(file.file.content).toBe('export {};');
  });

  it('clears the in-flight entry after a rejected download so a retry succeeds', async () => {
    const fake = createFakeGitHub({
      'octo/flaky': { files: { 'a.txt': 'ok' }, tarballFailures: 1 },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const problem = await captureProblem(service.getSnapshot({ owner: 'octo', repo: 'flaky' }));
    expect(problem.status).toBe(404);
    expect(tarballCallsFor(fake, 'flaky')).toBe(1);

    const snapshot = await service.getSnapshot({ owner: 'octo', repo: 'flaky' });
    expect(snapshot.files.get('a.txt')?.content).toBe('ok');
    expect(tarballCallsFor(fake, 'flaky')).toBe(2);
  });
});

describe('getFile content and omission', () => {
  async function contentService() {
    const fake = createFakeGitHub({
      'octo/content': {
        files: {
          'notes.txt': 'hello world',
          'src/lib/util.ts': 'export const util = true;\n',
          'image.bin': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
          'huge.txt': 'x'.repeat(600 * 1024),
        },
      },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });
    return { fake, service };
  }

  it('returns content for a small text file with full metadata', async () => {
    const { service } = await contentService();
    const result = await service.getFile({
      owner: 'octo',
      repo: 'content',
      path: 'src/lib/util.ts',
    });

    expect(result.file.path).toBe('src/lib/util.ts');
    expect(result.file.name).toBe('util.ts');
    expect(result.file.size).toBeGreaterThan(0);
    expect(result.file.fileClass).toBe('source');
    expect(result.file.isManifest).toBe(false);
    expect(result.file.language).toBe('TypeScript');
    expect(result.file.isBinary).toBe(false);
    expect(result.file.content).toBe('export const util = true;\n');
    expect(result.file.contentTruncated).toBe(false);
    expect(result.file.omittedReason).toBeUndefined();
  });

  it('omits binary content with an explicit reason', async () => {
    const { service } = await contentService();
    const result = await service.getFile({ owner: 'octo', repo: 'content', path: 'image.bin' });

    expect(result.file.isBinary).toBe(true);
    expect(result.file.content).toBeNull();
    expect(result.file.omittedReason).toBe('binary');
  });

  it('omits oversized text content with the too_large reason', async () => {
    const { service } = await contentService();
    const result = await service.getFile({ owner: 'octo', repo: 'content', path: 'huge.txt' });

    expect(result.file.isBinary).toBe(false);
    expect(result.file.content).toBeNull();
    expect(result.file.contentTruncated).toBe(true);
    expect(result.file.omittedReason).toBe('too_large');
  });

  it('returns 404 for a path absent from the snapshot', async () => {
    const { service } = await contentService();
    const problem = await captureProblem(
      service.getFile({ owner: 'octo', repo: 'content', path: 'missing.txt' }),
    );
    expect(problem.status).toBe(404);
  });
});

describe('review regression invariants', () => {
  it('preserves the requested revision ref on a cache hit for the same SHA', async () => {
    const sharedSha = 'deadbeef'.repeat(5);
    const fake = createFakeGitHub({
      'octo/tagged': {
        sha: sharedSha,
        files: { 'README.md': '# Tagged\n' },
      },
    });
    const service = createRepositoryService({ hmacSecret: SECRET, fetch: fake.fetch });

    const fromMain = await service.getSnapshot({ owner: 'octo', repo: 'tagged', ref: 'main' });
    const fromTag = await service.getSnapshot({ owner: 'octo', repo: 'tagged', ref: 'v1.0.0' });

    expect(fromMain.revision).toEqual({ ref: 'main', sha: sharedSha });
    expect(fromTag.revision).toEqual({ ref: 'v1.0.0', sha: sharedSha });
    expect(tarballCallsFor(fake, 'tagged')).toBe(1);
  });

  it('caches snapshots with large discarded binary files based on retained bytes only', async () => {
    const bigBinary = new Uint8Array(20 * 1024);
    bigBinary[0] = 0x00;
    const fake = createFakeGitHub({
      'octo/media': {
        files: {
          'README.md': '# Media\n',
          'video.bin': bigBinary,
        },
      },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      fetch: fake.fetch,
      cache: { maxTotalBytes: 8 * 1024, maxEntryBytes: 4 * 1024 },
    });

    await service.getSnapshot({ owner: 'octo', repo: 'media' });
    await service.getSnapshot({ owner: 'octo', repo: 'media' });

    expect(tarballCallsFor(fake, 'media')).toBe(1);
  });

  it('returns the exact same 404 detail for a hidden private repo as for a nonexistent repo', async () => {
    const fake = createFakeGitHub({
      'octo/secret': { private: true, files: { 'a.txt': 'hidden' } },
    });
    const service = createRepositoryService({
      hmacSecret: SECRET,
      serverToken: 'ghp_server_only_token',
      fetch: fake.fetch,
    });

    const hiddenPrivate = await captureProblem(
      service.getSnapshot({ owner: 'octo', repo: 'secret' }),
    );
    const missing = await captureProblem(service.getSnapshot({ owner: 'octo', repo: 'missing' }));

    expect(hiddenPrivate.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(hiddenPrivate.detail).toBe(missing.detail.replace('missing', 'secret'));
  });

  it('maps a 401 from an invalid serverToken on an anonymous request to 502 instead of 401', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ message: 'Bad credentials' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    const service = createRepositoryService({
      hmacSecret: SECRET,
      serverToken: 'ghp_expired_server_token',
      fetch: fakeFetch,
    });

    const problem = await captureProblem(service.getSnapshot({ owner: 'octo', repo: 'pub' }));
    expect(problem.status).toBe(502);
  });
});

describe('lifecycle scenario snapshots', () => {
  function recordingLogger(messages: string[]) {
    const record = (...args: unknown[]): void => {
      const message = args.find((arg) => typeof arg === 'string');
      if (typeof message === 'string') messages.push(message);
    };
    const logger = { debug: record, info: record, warn: record, error: record, trace: record };
    return { ...logger, child: () => logger } as never;
  }

  it('downloads a scenario repository every time, so its timing is never skipped', async () => {
    const messages: string[] = [];
    const service = createRepositoryService({
      hmacSecret: SECRET,
      fetch: forbiddenFetch,
      enableMockScenarios: true,
      logger: recordingLogger(messages),
    });

    await service.getSnapshot({ owner: 'mock', repo: 'gitg-slow', ref: 'develop' });
    await service.getSnapshot({ owner: 'mock', repo: 'gitg-slow', ref: 'develop' });
    expect(messages.filter((m) => m === 'downloading repository snapshot')).toHaveLength(2);
    expect(messages).not.toContain('served repository snapshot from cache');

    // The plain fixture keeps its normal cache.
    await service.getSnapshot({ owner: 'mock', repo: 'gitg' });
    await service.getSnapshot({ owner: 'mock', repo: 'gitg' });
    expect(messages).toContain('served repository snapshot from cache');
  }, 15_000);
});
