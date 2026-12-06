import { describe, expect, it } from 'bun:test';
import { createMockGitHubClient, isMockRepository } from '../github-client';

interface CapturedProblem {
  readonly status: number;
}

async function captureProblem(promise: Promise<unknown>): Promise<CapturedProblem> {
  try {
    await promise;
  } catch (error) {
    const candidate = error as { status?: unknown };
    if (typeof candidate.status !== 'number') throw error;
    return { status: candidate.status };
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

async function archiveEntries(bytes: Uint8Array): Promise<Map<string, File>> {
  return new Bun.Archive(bytes).files();
}

describe('isMockRepository', () => {
  it('matches mock/gitg case-insensitively', () => {
    expect(isMockRepository('mock', 'gitg')).toBe(true);
    expect(isMockRepository('MOCK', 'GitG')).toBe(true);
  });

  it('rejects every other repository', () => {
    expect(isMockRepository('mock', 'other')).toBe(false);
    expect(isMockRepository('octo', 'gitg')).toBe(false);
  });
});

describe('createMockGitHubClient', () => {
  const client = createMockGitHubClient();

  it('returns deterministic repository metadata', async () => {
    const metadata = await client.getRepository('mock', 'gitg');

    expect(metadata.owner).toBe('mock');
    expect(metadata.repo).toBe('gitg');
    expect(metadata.fullName).toBe('mock/gitg');
    expect(metadata.defaultBranch).toBe('main');
    expect(metadata.private).toBe(false);
    expect(metadata.url).toBe('https://github.com/mock/gitg');
  });

  it('resolves the main and develop branches to distinct SHAs', async () => {
    const main = await client.resolveRevision('mock', 'gitg', 'main');
    const develop = await client.resolveRevision('mock', 'gitg', 'develop');

    expect(main.empty).toBe(false);
    expect(main.sha).not.toBeNull();
    expect(develop.sha).not.toBeNull();
    expect(main.sha).not.toBe(develop.sha);
  });

  it('resolves the develop ref case-insensitively', async () => {
    const develop = await client.resolveRevision('mock', 'gitg', 'DEVELOP');
    const main = await client.resolveRevision('mock', 'gitg', 'main');
    expect(develop.sha).not.toBe(main.sha);
  });

  it('resolves a tag to its branch commit', async () => {
    const tag = await client.resolveRevision('mock', 'gitg', 'v1.0.0');
    const main = await client.resolveRevision('mock', 'gitg', 'main');
    expect(tag.sha).toBe(main.sha);
  });

  it('resolves a raw commit SHA', async () => {
    const main = await client.resolveRevision('mock', 'gitg', 'main');
    const bySha = await client.resolveRevision('mock', 'gitg', main.sha ?? '');
    expect(bySha.sha).toBe(main.sha);
  });

  it('defaults to the main branch when no ref is given', async () => {
    const revision = await client.resolveRevision('mock', 'gitg');
    expect(revision.ref).toBe('main');
    expect(revision.sha).not.toBeNull();
  });

  it('throws RFC 9457 404 for an unknown ref', async () => {
    const problem = await captureProblem(client.resolveRevision('mock', 'gitg', 'does-not-exist'));
    expect(problem.status).toBe(404);
  });

  it('packs a multi-language archive under a single root folder', async () => {
    const download = await client.downloadTarball('mock', 'gitg', 'main');
    const bytes = await readStream(download.stream);

    expect(download.contentLength).toBe(bytes.byteLength);

    const entries = await archiveEntries(bytes);
    const paths = [...entries.keys()];
    const roots = new Set(paths.map((path) => path.split('/')[0]));

    expect(roots.size).toBe(1);

    const relative = new Set(paths.map((path) => path.split('/').slice(1).join('/')));
    for (const expected of [
      'package.json',
      'tsconfig.json',
      'Cargo.toml',
      'pyproject.toml',
      'go.mod',
      'Dockerfile',
      'README.md',
      'src/main.tsx',
      'src/App.tsx',
      'src/lib.rs',
      'src/main.rs',
      'cmd/server/main.go',
      'services/api/main.py',
      'src/main/java/com/example/App.java',
    ]) {
      expect(relative.has(expected)).toBe(true);
    }
  });

  it('carries path aliases in tsconfig.json', async () => {
    const download = await client.downloadTarball('mock', 'gitg', 'main');
    const bytes = await readStream(download.stream);
    const entries = await archiveEntries(bytes);
    const entry = [...entries.entries()].find(([path]) => path.endsWith('/tsconfig.json'));

    expect(entry).toBeDefined();
    const contents = (await entry?.[1].text()) ?? '';
    expect(contents).toContain('"paths"');
    expect(contents).toContain('@components/*');
  });

  it('serves different content for the develop branch', async () => {
    const main = await readStream((await client.downloadTarball('mock', 'gitg', 'main')).stream);
    const develop = await readStream(
      (await client.downloadTarball('mock', 'gitg', 'develop')).stream,
    );

    expect(main.byteLength).not.toBe(develop.byteLength);

    const developEntries = await archiveEntries(develop);
    const relative = new Set(
      [...developEntries.keys()].map((path) => path.split('/').slice(1).join('/')),
    );
    expect(relative.has('services/api/experimental.py')).toBe(true);
  });

  it('is byte-for-byte deterministic across downloads', async () => {
    const first = await readStream((await client.downloadTarball('mock', 'gitg', 'main')).stream);
    const second = await readStream((await client.downloadTarball('mock', 'gitg', 'main')).stream);

    expect(Array.from(first)).toEqual(Array.from(second));
  });

  it('throws RFC 9457 404 for an unknown tarball ref', async () => {
    const problem = await captureProblem(client.downloadTarball('mock', 'gitg', 'nope'));
    expect(problem.status).toBe(404);
  });
});
