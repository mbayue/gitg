/**
 * Streaming untrusted-tarball extraction for the repositories `Module`.
 *
 * Converts any `.tar.gz` byte stream (GitHub `git archive` output or an
 * adversarial archive) into a bounded, sanitized `Snapshot` entirely in memory:
 * no disk writes, no script or hook execution, and hard caps on compressed and
 * decompressed bytes. Failure modes cross the trust boundary as RFC 9457
 * problems ({@link ApiProblemError}): `413` when a byte cap is exceeded before
 * buffering, `422` for unsafe paths or corrupt gzip/tar streams.
 */

import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiProblemError } from '@server/lib/http/problem';
import { extract as createTarExtract, type ExtractEvents } from 'tar-stream';
import { classifyFile, type FileClass } from './classifier';
import { isAbortLike } from './github-errors';
import { safeRelativePathSchema } from './schemas';
import { buildFileTree, findImportantFiles, type TreeNode } from './tree';

/** Hard cap on the compressed archive bytes read from the source stream. */
export const MAX_COMPRESSED_BYTES = 100 * 1024 * 1024;

/** Hard cap on the decompressed bytes produced before OOM (gzip-bomb guard). */
export const MAX_DECOMPRESSED_BYTES = 500 * 1024 * 1024;

/** Largest single file whose UTF-8 content is retained in the snapshot. */
export const MAX_FILE_BYTES = 500 * 1024;

/** Maximum number of eligible files retained in a snapshot before truncation. */
export const MAX_FILES = 10_000;

/**
 * Hard cap on total tar entries scanned (skipped entries included), stopping a
 * compressed bomb of millions of tiny/empty headers from exhausting CPU or RAM.
 */
export const MAX_ARCHIVE_ENTRIES = 100_000;

/** Bytes sampled from the head of a file to decide binary versus text. */
export const BINARY_SNIFF_BYTES = 8 * 1024;

/**
 * Directory segments that are generated, vendored, cached, or VCS noise.
 * Any file whose path crosses one of these is excluded before prioritization.
 */
export const NOISE_DIRECTORIES: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'vendor',
  'dist',
  'build',
  '.next',
  'target',
  '__pycache__',
  '.venv',
  'coverage',
]);

const BINARY_NON_PRINTABLE_RATIO = 0.3;

const UTF8_DECODER = new TextDecoder('utf-8');

type EntryStream = ExtractEvents['entry'][1];

/** Optional per-call cap overrides so tests can exercise every limit quickly. */
export interface ExtractTarballOptions {
  readonly maxCompressedBytes?: number;
  readonly maxDecompressedBytes?: number;
  readonly maxFileBytes?: number;
  readonly maxFiles?: number;
  readonly maxArchiveEntries?: number;
  /** Optional abort signal bounding stream extraction to the ingestion budget. */
  readonly signal?: AbortSignal;
}

/** One sanitized file from a {@link Snapshot}, with retained UTF-8 content. */
export interface SnapshotFileEntry {
  readonly path: string;
  readonly size: number;
  readonly fileClass: FileClass;
  readonly isManifest: boolean;
  readonly language: string | null;
  readonly isBinary: boolean;
  readonly contentTruncated: boolean;
  readonly content: string | null;
}

/** The bounded, sanitized result of extracting a `Repository` archive. */
export interface Snapshot {
  /** Eligible file entries encountered before the file cap was applied. */
  readonly totalFiles: number;
  /** Files retained after the cap and prioritization (<= `maxFiles`). */
  readonly indexedFiles: number;
  /** `true` when {@link totalFiles} exceeded the file cap. */
  readonly truncated: boolean;
  readonly files: readonly SnapshotFileEntry[];
  readonly tree: readonly TreeNode[];
  readonly importantFiles: readonly string[];
}

interface EntryPayload {
  readonly content: string | null;
  readonly isBinary: boolean;
  readonly contentTruncated: boolean;
}

interface CandidateRank {
  readonly path: string;
  readonly tier: number;
  readonly depth: number;
}

interface RetainedEntry {
  readonly file: SnapshotFileEntry;
  readonly tier: number;
  readonly depth: number;
}

export function candidateRank(path: string, classification = classifyFile(path)): CandidateRank {
  return { path, tier: priorityTier(classification), depth: path.split('/').length - 1 };
}

export function compareCandidateRanks(a: CandidateRank, b: CandidateRank): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.depth !== b.depth) return a.depth - b.depth;
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

function findWorstRetained(retained: ReadonlyMap<string, RetainedEntry>): RetainedEntry | null {
  let worst: RetainedEntry | null = null;
  for (const entry of retained.values()) {
    if (
      worst === null ||
      compareCandidateRanks(
        { path: entry.file.path, tier: entry.tier, depth: entry.depth },
        { path: worst.file.path, tier: worst.tier, depth: worst.depth },
      ) > 0
    ) {
      worst = entry;
    }
  }
  return worst;
}

/**
 * Extract a `.tar.gz` stream into a {@link Snapshot}. The source is never
 * buffered whole: compressed and decompressed bytes are counted as they flow,
 * at most `maxFiles` prioritized entries are retained in memory during parsing,
 * and the stream is cancelled the moment any cap is exceeded.
 */
export async function extractTarballSnapshot(
  archive: ReadableStream<Uint8Array>,
  options: ExtractTarballOptions = {},
): Promise<Snapshot> {
  const maxCompressedBytes = options.maxCompressedBytes ?? MAX_COMPRESSED_BYTES;
  const maxDecompressedBytes = options.maxDecompressedBytes ?? MAX_DECOMPRESSED_BYTES;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const maxArchiveEntries = options.maxArchiveEntries ?? MAX_ARCHIVE_ENTRIES;

  const decompressed = archive
    .pipeThrough(
      cappedByteStream(
        maxCompressedBytes,
        `compressed archive exceeds the ${maxCompressedBytes} byte limit`,
      ),
    )
    .pipeThrough(gzipDecompressor())
    .pipeThrough(
      cappedByteStream(
        maxDecompressedBytes,
        `decompressed archive exceeds the ${maxDecompressedBytes} byte limit`,
      ),
    );

  let archiveEntries = 0;
  let worstRetained: RetainedEntry | null = null;
  const seenPaths = new Set<string>();
  const retainedByPath = new Map<string, RetainedEntry>();
  const root: { name: string | null } = { name: null };

  const tarExtract = createTarExtract();
  tarExtract.on('entry', (header, stream, next) => {
    archiveEntries += 1;
    if (archiveEntries > maxArchiveEntries) {
      tarExtract.destroy(
        new ApiProblemError(413, `archive exceeds the ${maxArchiveEntries} entry limit`),
      );
      return;
    }

    // Inspect the entry type before any path handling. `tar-stream` already
    // consumes gnu-long-path and pax metadata entries internally, so anything
    // that is not a regular file — directory, symlink, link, fifo, device, or
    // unknown — is drained and skipped without error.
    if (header.type !== 'file') {
      drainEntry(stream, next);
      return;
    }

    let path: string;
    try {
      path = resolveEntryPath(header.name, root);
    } catch (error) {
      tarExtract.destroy(asError(error));
      return;
    }

    if (isNoisePath(path)) {
      drainEntry(stream, next);
      return;
    }

    seenPaths.add(path);

    if (maxFiles <= 0) {
      drainEntry(stream, next);
      return;
    }

    const classification = classifyFile(path);
    const rank = candidateRank(path, classification);

    const alreadyRetained = retainedByPath.has(path);
    if (!alreadyRetained && retainedByPath.size >= maxFiles) {
      worstRetained ??= findWorstRetained(retainedByPath);
      if (
        worstRetained !== null &&
        compareCandidateRanks(rank, {
          path: worstRetained.file.path,
          tier: worstRetained.tier,
          depth: worstRetained.depth,
        }) >= 0
      ) {
        // Strictly worse than every currently retained file; drain without retaining bytes.
        drainEntry(stream, next);
        return;
      }
    }

    void readEntryPayload(stream, header.size, maxFileBytes).then(
      (payload) => {
        if (!alreadyRetained && retainedByPath.size >= maxFiles && worstRetained !== null) {
          retainedByPath.delete(worstRetained.file.path);
        }
        retainedByPath.set(path, {
          file: {
            path,
            size: header.size,
            fileClass: classification.fileClass,
            isManifest: classification.isManifest,
            language: classification.language,
            isBinary: payload.isBinary,
            contentTruncated: payload.contentTruncated,
            content: payload.content,
          },
          tier: rank.tier,
          depth: rank.depth,
        });
        worstRetained = retainedByPath.size >= maxFiles ? findWorstRetained(retainedByPath) : null;
        next();
      },
      (error) => {
        tarExtract.destroy(asError(error));
      },
    );
  });

  const readable = Readable.fromWeb(
    decompressed as unknown as Parameters<typeof Readable.fromWeb>[0],
  );
  try {
    if (options.signal) {
      await pipeline(readable, tarExtract as unknown as Writable, { signal: options.signal });
    } else {
      await pipeline(readable, tarExtract as unknown as Writable);
    }
  } catch (error) {
    if (error instanceof ApiProblemError) throw error;
    if (isAbortLike(error) || options.signal?.aborted) {
      throw new ApiProblemError(
        504,
        'GitHub did not respond in time while streaming the repository archive.',
        { cause: error },
      );
    }
    throw new ApiProblemError(422, 'the archive is not a readable gzip-compressed tar stream', {
      cause: error,
    });
  }

  const retainedFiles = Array.from(retainedByPath.values(), (entry) => entry.file).sort(
    comparePaths,
  );
  const totalFiles = seenPaths.size;
  return {
    totalFiles,
    indexedFiles: retainedFiles.length,
    truncated: totalFiles > maxFiles,
    files: retainedFiles,
    tree: buildFileTree(retainedFiles),
    importantFiles: findImportantFiles(retainedFiles),
  };
}

/**
 * A `TransformStream` that errors with an RFC 9457 `413` once the running byte
 * count exceeds `limit`. Erroring the transform cancels the upstream source.
 */
function cappedByteStream(limit: number, detail: string): TransformStream<Uint8Array, Uint8Array> {
  let total = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > limit) {
        controller.error(new ApiProblemError(413, detail));
        return;
      }
      controller.enqueue(chunk);
    },
  });
}

/**
 * `DecompressionStream('gzip')` typed for byte-stream piping. Bun types the
 * writable side as `WritableStream<BufferSource>`; the pipeline only ever
 * writes `Uint8Array` chunks, so this narrows it at the seam.
 */
function gzipDecompressor(): ReadableWritablePair<Uint8Array, Uint8Array> {
  return new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
}

/**
 * Resolve a `'file'` entry's path: require a single top-level `<root>/` prefix
 * (fixed by the first file entry), strip it, and validate the remainder with
 * the shared strict path validator. Throws `422` for traversal, absolute,
 * backslash, Windows-drive, control-character, or out-of-root paths.
 */
function resolveEntryPath(name: string, root: { name: string | null }): string {
  let prefix = root.name;
  if (prefix === null) {
    const separator = name.indexOf('/');
    if (separator <= 0) {
      throw new ApiProblemError(422, 'archive entry is not inside a single top-level directory');
    }
    const candidate = name.slice(0, separator);
    if (!safeRelativePathSchema.safeParse(candidate).success) {
      throw new ApiProblemError(422, 'archive entry has an unsafe root directory');
    }
    prefix = candidate;
    root.name = candidate;
  }

  const directory = `${prefix}/`;
  if (!name.startsWith(directory)) {
    throw new ApiProblemError(422, 'archive entry is outside the archive root directory');
  }

  const relative = name.slice(directory.length);
  if (!safeRelativePathSchema.safeParse(relative).success) {
    throw new ApiProblemError(422, 'archive entry has an unsafe path');
  }

  return relative;
}

/** Exclude generated, vendored, cached, and VCS directories anywhere in a path. */
export function isNoisePath(relative: string): boolean {
  const segments = relative.split('/');
  for (let index = 0; index < segments.length - 1; index++) {
    const segment = segments[index];
    if (segment !== undefined && NOISE_DIRECTORIES.has(segment)) return true;
  }
  return false;
}

/** Drain a skipped entry so `tar-stream` can advance to the next header. */
function drainEntry(stream: EntryStream, next: (error?: Error | null) => void): void {
  stream.on('end', () => next());
  stream.resume();
}

/**
 * Read one file entry, sniffing the first {@link BINARY_SNIFF_BYTES} as soon as
 * they arrive. Binary payloads are discarded immediately once detected; text
 * files over `maxFileBytes` are drained without retaining the full buffer;
 * text files at or below the cap are decoded as UTF-8.
 */
function readEntryPayload(
  stream: EntryStream,
  declaredSize: number,
  maxFileBytes: number,
): Promise<EntryPayload> {
  return new Promise((resolve, reject) => {
    const retainPayload = declaredSize <= maxFileBytes;
    const chunks: Uint8Array[] = [];
    let buffered = 0;
    let sniffed = false;
    let discardedAsBinary = false;
    let settled = false;

    const finishResolve = (payload: EntryPayload): void => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    const finishReject = (error: unknown): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    stream.on('data', (chunk: unknown) => {
      if (!(chunk instanceof Uint8Array) || discardedAsBinary) return;

      if (retainPayload) {
        chunks.push(chunk);
        buffered += chunk.byteLength;
      } else if (buffered < BINARY_SNIFF_BYTES) {
        const sampleSize = Math.min(BINARY_SNIFF_BYTES - buffered, chunk.byteLength);
        chunks.push(chunk.subarray(0, sampleSize));
        buffered += sampleSize;
      }

      if (!sniffed && buffered >= BINARY_SNIFF_BYTES) {
        sniffed = true;
        const sample = concatBytes(chunks, Math.min(buffered, BINARY_SNIFF_BYTES));
        if (looksBinary(sample)) {
          discardedAsBinary = true;
          chunks.length = 0;
          buffered = 0;
        }
      }
    });

    stream.on('error', (error: unknown) => {
      chunks.length = 0;
      finishReject(error);
    });

    stream.on('close', () => {
      if (!settled) {
        chunks.length = 0;
        finishReject(new Error('archive entry stream closed before completing'));
      }
    });

    stream.on('end', () => {
      if (discardedAsBinary) {
        finishResolve({ content: null, isBinary: true, contentTruncated: false });
        return;
      }

      const payload = concatBytes(chunks, buffered);
      const isBinary = !sniffed && looksBinary(payload.subarray(0, BINARY_SNIFF_BYTES));

      if (isBinary) {
        finishResolve({ content: null, isBinary: true, contentTruncated: false });
        return;
      }
      if (!retainPayload) {
        finishResolve({ content: null, isBinary: false, contentTruncated: true });
        return;
      }
      finishResolve({
        content: UTF8_DECODER.decode(payload),
        isBinary: false,
        contentTruncated: false,
      });
    });
  });
}

/** NUL byte or a high ratio of non-printable bytes marks a payload binary. */
function looksBinary(sample: Uint8Array): boolean {
  if (sample.byteLength === 0) return false;

  let nonPrintable = 0;
  for (const byte of sample) {
    if (byte === 0) return true;
    const isAllowedWhitespace = byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d;
    if (byte === 0x7f || (byte < 0x20 && !isAllowedWhitespace)) nonPrintable++;
  }

  return nonPrintable / sample.byteLength > BINARY_NON_PRINTABLE_RATIO;
}

function priorityTier(file: Pick<SnapshotFileEntry, 'fileClass' | 'isManifest'>): number {
  if (file.isManifest) return 1;
  if (file.fileClass === 'entry' || file.fileClass === 'source') return 2;
  if (file.fileClass === 'test' || file.fileClass === 'doc' || file.fileClass === 'config') {
    return 3;
  }
  return 4;
}

function comparePaths(a: { readonly path: string }, b: { readonly path: string }): number {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

function concatBytes(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    const remaining = total - offset;
    if (remaining <= 0) break;
    if (chunk.byteLength <= remaining) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    } else {
      out.set(chunk.subarray(0, remaining), offset);
      offset += remaining;
    }
  }
  return out;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
