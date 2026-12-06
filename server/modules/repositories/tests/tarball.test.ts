import { describe, expect, it } from 'bun:test';
import { pack } from 'tar-stream';
import { extractTarballSnapshot } from '../index';

type EntryType = 'file' | 'directory' | 'symlink' | 'link' | 'fifo';

interface TarEntry {
  readonly name: string;
  readonly body?: string | Uint8Array;
  readonly type?: EntryType;
  readonly linkname?: string;
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function buildTar(entries: readonly TarEntry[]): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const archive = pack();
    const chunks: Uint8Array[] = [];
    archive.on('data', (chunk: unknown) => {
      if (chunk instanceof Uint8Array) chunks.push(chunk);
    });
    archive.on('end', () => resolve(concatChunks(chunks)));
    archive.on('error', reject);

    for (const entry of entries) {
      const header: { name: string; type?: EntryType; linkname?: string } = { name: entry.name };
      if (entry.type !== undefined) header.type = entry.type;
      if (entry.linkname !== undefined) header.linkname = entry.linkname;
      if (entry.body === undefined) archive.entry(header);
      else archive.entry(header, entry.body);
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

function toStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function extractEntries(
  entries: readonly TarEntry[],
  options?: Parameters<typeof extractTarballSnapshot>[1],
) {
  const tar = await buildTar(entries);
  return extractTarballSnapshot(toStream(await gzip(tar)), options);
}

async function extractTarBytes(
  tar: Uint8Array,
  options?: Parameters<typeof extractTarballSnapshot>[1],
) {
  return extractTarballSnapshot(toStream(await gzip(tar)), options);
}

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

/** Hand-encode a single 512-byte ustar header (needed for `pax_global_header`). */
function encodeTarHeader(name: string, size: number, typeflag: string): Uint8Array {
  const header = new Uint8Array(512);
  const write = (text: string, offset: number) => {
    for (let index = 0; index < text.length; index++) {
      header[offset + index] = text.charCodeAt(index);
    }
  };

  write(name, 0);
  write(octal(0o644, 8), 100);
  write(octal(0, 8), 108);
  write(octal(0, 8), 116);
  write(octal(size, 12), 124);
  write(octal(0, 12), 136);
  header.fill(0x20, 148, 156);
  write(typeflag, 156);
  write('ustar\0', 257);
  write('00', 263);

  let checksum = 0;
  for (const byte of header) checksum += byte;
  write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);

  return header;
}

function padTo512(bytes: Uint8Array): Uint8Array {
  const remainder = bytes.byteLength % 512;
  if (remainder === 0) return bytes;
  return concatChunks([bytes, new Uint8Array(512 - remainder)]);
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (`${length}`.length + body.length !== length) {
    length = `${length}`.length + body.length;
  }
  return `${length}${body}`;
}

/** Prepend a GitHub `git archive`-style global PAX header to raw tar bytes. */
function withPaxGlobalHeader(tar: Uint8Array, comment: string): Uint8Array {
  const body = new TextEncoder().encode(paxRecord('comment', comment));
  const block = encodeTarHeader('pax_global_header', body.byteLength, 'g');
  return concatChunks([block, padTo512(body), tar]);
}

/** Assert the promise rejects with an RFC 9457 problem of the given status. */
async function expectProblem(promise: Promise<unknown>, status: number): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect((error as { status?: number }).status).toBe(status);
    return;
  }
  throw new Error(`expected a 413/422 ApiProblemError with status ${status}`);
}

describe('extractTarballSnapshot', () => {
  it('extracts files under a single root, strips the prefix, and builds tree and important files', async () => {
    const snapshot = await extractEntries([
      { name: 'owner-repo-sha/', type: 'directory' },
      { name: 'owner-repo-sha/package.json', body: '{ "name": "demo" }' },
      { name: 'owner-repo-sha/README.md', body: '# Demo\n' },
      { name: 'owner-repo-sha/src/index.ts', body: 'export const x = 1;\n' },
      { name: 'owner-repo-sha/src/util.ts', body: 'export const y = 2;\n' },
    ]);

    expect(snapshot.totalFiles).toBe(4);
    expect(snapshot.indexedFiles).toBe(4);
    expect(snapshot.truncated).toBe(false);

    expect(snapshot.files.map((file) => file.path)).toEqual([
      'README.md',
      'package.json',
      'src/index.ts',
      'src/util.ts',
    ]);

    const packageJson = snapshot.files.find((file) => file.path === 'package.json');
    expect(packageJson).toEqual({
      path: 'package.json',
      size: 18,
      fileClass: 'config',
      isManifest: true,
      language: 'JSON',
      isBinary: false,
      contentTruncated: false,
      content: '{ "name": "demo" }',
    });

    expect(snapshot.importantFiles).toEqual([
      'package.json',
      'src/index.ts',
      'src/util.ts',
      'README.md',
    ]);

    expect(snapshot.tree.map((node) => node.name)).toEqual(['src', 'README.md', 'package.json']);
  });

  it('returns an empty snapshot when the archive only contains skipped entries', async () => {
    const snapshot = await extractEntries([
      { name: 'owner-repo-sha/', type: 'directory' },
      { name: 'owner-repo-sha/link', type: 'symlink', linkname: '/etc/passwd' },
    ]);

    expect(snapshot.totalFiles).toBe(0);
    expect(snapshot.indexedFiles).toBe(0);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.files).toEqual([]);
    expect(snapshot.tree).toEqual([]);
    expect(snapshot.importantFiles).toEqual([]);
  });

  it('silently skips directory, symlink, hardlink, and fifo entries', async () => {
    const snapshot = await extractEntries([
      { name: 'owner-repo-sha/', type: 'directory' },
      { name: 'owner-repo-sha/src/', type: 'directory' },
      { name: 'owner-repo-sha/src/index.ts', body: 'export {};\n' },
      { name: 'owner-repo-sha/link', type: 'symlink', linkname: '/etc/passwd' },
      { name: 'owner-repo-sha/hard', type: 'link', linkname: 'src/index.ts' },
      { name: 'owner-repo-sha/pipe', type: 'fifo' },
    ]);

    expect(snapshot.files.map((file) => file.path)).toEqual(['src/index.ts']);
    expect(snapshot.totalFiles).toBe(1);
    expect(snapshot.files[0]?.content).toBe('export {};\n');
  });

  it('extracts a GitHub-style archive that starts with a pax_global_header entry', async () => {
    const tar = withPaxGlobalHeader(
      await buildTar([{ name: 'owner-repo-sha/src/index.ts', body: 'export {};\n' }]),
      'a'.repeat(40),
    );

    const snapshot = await extractTarBytes(tar);

    expect(snapshot.files.map((file) => file.path)).toEqual(['src/index.ts']);
    expect(snapshot.files[0]?.content).toBe('export {};\n');
  });

  it('handles PAX long paths longer than 100 characters', async () => {
    const longPath = `src/${'deep/'.repeat(30)}file.ts`;
    expect(longPath.length).toBeGreaterThan(100);

    const snapshot = await extractEntries([
      { name: `owner-repo-sha/${longPath}`, body: 'export const z = 3;\n' },
    ]);

    expect(snapshot.files.map((file) => file.path)).toEqual([longPath]);
    expect(snapshot.files[0]?.content).toBe('export const z = 3;\n');
  });

  it('aborts a compressed stream over the cap with 413 and cancels the source', async () => {
    const gz = await gzip(
      await buildTar([{ name: 'owner-repo-sha/a.txt', body: 'x'.repeat(2000) }]),
    );
    let cancelled = false;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(gz);
      },
      cancel() {
        cancelled = true;
      },
    });

    await expectProblem(extractTarballSnapshot(source, { maxCompressedBytes: 8 }), 413);
    expect(cancelled).toBe(true);
  });

  it('aborts a decompressed stream over the cap with 413', async () => {
    await expectProblem(
      extractEntries([{ name: 'owner-repo-sha/a.txt', body: 'x'.repeat(200_000) }], {
        maxDecompressedBytes: 1024,
      }),
      413,
    );
  });

  it('rejects a corrupt gzip stream with 422', async () => {
    await expectProblem(
      extractTarballSnapshot(toStream(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))),
      422,
    );
  });

  it('rejects a truncated tar stream with 422', async () => {
    const tar = await buildTar([
      { name: 'owner-repo-sha/a.txt', body: 'x'.repeat(2000) },
      { name: 'owner-repo-sha/b.txt', body: 'y'.repeat(2000) },
    ]);
    await expectProblem(extractTarBytes(tar.subarray(0, 600)), 422);
  });

  it.each([
    ['zip-slip traversal', 'owner-repo-sha/../evil.txt'],
    ['absolute path', '/etc/passwd'],
    ['backslash path', 'owner-repo-sha\\evil/x.txt'],
    ['Windows drive prefix', 'C:/Windows/System32'],
    ['control character', 'owner-repo-sha/a\u0001b.txt'],
  ])('rejects an entry with a %s with 422', async (_label, name) => {
    await expectProblem(extractEntries([{ name, body: 'x' }]), 422);
  });

  it('rejects an entry outside the first file entry root with 422', async () => {
    await expectProblem(
      extractEntries([
        { name: 'owner-repo-sha/a.txt', body: 'x' },
        { name: 'other-repo/b.txt', body: 'y' },
      ]),
      422,
    );
  });

  it('rejects a top-level file that has no root directory with 422', async () => {
    await expectProblem(extractEntries([{ name: 'loose.txt', body: 'x' }]), 422);
  });

  it('flags NUL and high-control payloads as binary and discards their content', async () => {
    const snapshot = await extractEntries([
      { name: 'owner-repo-sha/a.bin', body: new Uint8Array([0x41, 0x00, 0x42]) },
      { name: 'owner-repo-sha/b.bin', body: new Uint8Array(64).fill(0x01) },
    ]);

    expect(snapshot.files).toEqual([
      {
        path: 'a.bin',
        size: 3,
        fileClass: 'other',
        isManifest: false,
        language: null,
        isBinary: true,
        contentTruncated: false,
        content: null,
      },
      {
        path: 'b.bin',
        size: 64,
        fileClass: 'other',
        isManifest: false,
        language: null,
        isBinary: true,
        contentTruncated: false,
        content: null,
      },
    ]);
  });

  it('retains non-ASCII UTF-8 text without misclassifying it as binary', async () => {
    const body = 'héllo — 世界 🚀\n';
    const snapshot = await extractEntries([{ name: 'owner-repo-sha/notes.txt', body }]);

    expect(snapshot.files[0]).toMatchObject({
      isBinary: false,
      contentTruncated: false,
      content: body,
    });
  });

  it('truncates UTF-8 text larger than the file cap without retaining content', async () => {
    const snapshot = await extractEntries(
      [{ name: 'owner-repo-sha/big.txt', body: 'x'.repeat(200) }],
      {
        maxFileBytes: 50,
      },
    );

    expect(snapshot.files[0]).toEqual({
      path: 'big.txt',
      size: 200,
      fileClass: 'doc',
      isManifest: false,
      language: 'Text',
      isBinary: false,
      contentTruncated: true,
      content: null,
    });
  });

  it('excludes noise directories while keeping docs, tests, and .github', async () => {
    const noise = [
      'node_modules/left-pad/index.js',
      '.git/config',
      'dist/bundle.js',
      'build/out.js',
      '.next/cache.js',
      'target/debug/app.rs',
      '__pycache__/mod.pyc',
      '.venv/lib/site.py',
      'coverage/lcov.info',
      'vendor/pkg/pkg.go',
    ];
    const eligible = [
      'docs/guide.md',
      'tests/app.test.ts',
      '.github/workflows/ci.yml',
      'src/app.ts',
    ];

    const snapshot = await extractEntries([
      ...noise.map((path) => ({ name: `owner-repo-sha/${path}`, body: 'x' })),
      ...eligible.map((path) => ({ name: `owner-repo-sha/${path}`, body: 'x' })),
    ]);

    expect(snapshot.totalFiles).toBe(eligible.length);
    expect(snapshot.files.map((file) => file.path).sort()).toEqual([...eligible].sort());
  });

  it('retains higher-priority files with accurate counts when over the file cap', async () => {
    const snapshot = await extractEntries(
      [
        { name: 'owner-repo-sha/README.md', body: 'readme' },
        { name: 'owner-repo-sha/package.json', body: '{}' },
        { name: 'owner-repo-sha/assets/logo.png', body: 'png' },
        { name: 'owner-repo-sha/src/zeta.ts', body: 'export {};' },
        { name: 'owner-repo-sha/src/alpha.test.ts', body: 'test' },
      ],
      { maxFiles: 3 },
    );

    expect(snapshot.totalFiles).toBe(5);
    expect(snapshot.indexedFiles).toBe(3);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.files.map((file) => file.path)).toEqual([
      'README.md',
      'package.json',
      'src/zeta.ts',
    ]);
    expect(snapshot.importantFiles).toEqual(['package.json', 'src/zeta.ts', 'README.md']);
  });

  it('breaks prioritization ties by shallower depth then lexicographic path', async () => {
    const shallow = await extractEntries(
      [
        { name: 'owner-repo-sha/a/b/c/deep.ts', body: 'x' },
        { name: 'owner-repo-sha/shallow.ts', body: 'x' },
      ],
      { maxFiles: 1 },
    );
    expect(shallow.files.map((file) => file.path)).toEqual(['shallow.ts']);

    const lexical = await extractEntries(
      [
        { name: 'owner-repo-sha/bbb.ts', body: 'x' },
        { name: 'owner-repo-sha/aaa.ts', body: 'x' },
      ],
      { maxFiles: 1 },
    );
    expect(lexical.files.map((file) => file.path)).toEqual(['aaa.ts']);
  });

  it('deduplicates repeated tar entry paths so tree and files stay in sync', async () => {
    const snapshot = await extractEntries([
      { name: 'owner-repo-sha/src/app.ts', body: 'export const v = 1;\n' },
      { name: 'owner-repo-sha/src/app.ts', body: 'export const v = 2;\n' },
    ]);

    expect(snapshot.totalFiles).toBe(1);
    expect(snapshot.indexedFiles).toBe(1);
    expect(snapshot.files.map((file) => file.path)).toEqual(['src/app.ts']);
    expect(snapshot.files[0]?.content).toBe('export const v = 2;\n');
    const srcDir = snapshot.tree[0];
    expect(srcDir?.type).toBe('directory');
    if (srcDir?.type === 'directory') {
      expect(srcDir.children).toHaveLength(1);
    }
  });

  it('maps an aborted extraction signal mid-stream to 504 instead of 422', async () => {
    const controller = new AbortController();
    let resolvePull!: () => void;
    const pulled = new Promise<void>((resolve) => {
      resolvePull = resolve;
    });
    const stalled = new ReadableStream<Uint8Array>({
      pull() {
        resolvePull();
        return new Promise<void>((resolve) => {
          controller.signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    });

    const extraction = extractTarballSnapshot(stalled, { signal: controller.signal });
    await pulled;
    controller.abort(new DOMException('The operation timed out', 'TimeoutError'));

    await expectProblem(extraction, 504);
  });

  it('rejects archives exceeding maxArchiveEntries with 413', async () => {
    await expectProblem(
      extractEntries(
        [
          { name: 'owner-repo-sha/a.txt', body: '1' },
          { name: 'owner-repo-sha/b.txt', body: '2' },
          { name: 'owner-repo-sha/c.txt', body: '3' },
        ],
        { maxArchiveEntries: 2 },
      ),
      413,
    );
  });

  it('discards binary payloads larger than 8 KB as soon as binary bytes are sniffed', async () => {
    const payload = new Uint8Array(64 * 1024);
    payload.fill(0x41);
    payload[100] = 0x00;

    const snapshot = await extractEntries([
      { name: 'owner-repo-sha/assets/font.bin', body: payload },
    ]);

    expect(snapshot.files[0]).toMatchObject({
      path: 'assets/font.bin',
      size: 64 * 1024,
      isBinary: true,
      contentTruncated: false,
      content: null,
    });
  });
});
