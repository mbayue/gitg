/**
 * The repositories `Module` orchestration layer.
 *
 * `createRepositoryService` composes the two `GitHubClient` `Adapter`s and the
 * streaming tarball extractor into a deep `Interface` (`getSnapshot`,
 * `getFile`) that enforces every BYOK, private-repository, caching, and
 * single-flight invariant in one place. Callers never see GitHub or caching
 * details, and the mock adapter is selected once at this seam.
 */

import { ApiProblemError } from '@server/lib/http/problem';
import { createSnapshotCache } from './cache';
import { type ChangedFile, compareFiles } from './changes';
import type { FileClass } from './classifier';
import {
  type CommitRelation,
  DEFAULT_GITHUB_TIMEOUT_MS,
  type GitHubClient,
  type GitHubClientFetch,
  type GitHubClientLogger,
  MAX_LISTED_NAMES,
  type PullRequest,
  type RepositoryMetadata,
  type RevisionKind,
  type RevisionListItem,
} from './github-client';
import { revisionNotFound } from './github-errors';
import { createMockGitHubClient, isMockRepository, isMockScenarioRepository } from './mock-client';
import { createOctokitGitHubClient } from './octokit-client';
import { revisionRefSchema, safeRelativePathSchema } from './schemas';
import { extractTarballSnapshot, type Snapshot, type SnapshotFileEntry } from './tarball';
import type { TreeNode } from './tree';

/** Maximum number of `Snapshot`s retained in memory. */
export const SNAPSHOT_CACHE_MAX_ENTRIES = 20;

/** Maximum total retained snapshot bytes across all cached entries (128 MiB). */
export const SNAPSHOT_CACHE_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

/** Snapshots larger than this are served without being cached (64 MiB). */
export const SNAPSHOT_CACHE_MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** Lifetime of a public `Snapshot` cache entry (15 minutes). */
export const PUBLIC_SNAPSHOT_TTL_MS = 15 * 60 * 1000;

/** Lifetime of a private `HMAC(token)` `Snapshot` cache entry (5 minutes). */
export const PRIVATE_SNAPSHOT_TTL_MS = 5 * 60 * 1000;

const PUBLIC_SCOPE = 'public';

/** A `Revision` resolved to an immutable commit SHA (or `null` when empty). */
export interface RepositoryRevision {
  readonly ref: string;
  readonly sha: string | null;
}

/** Live repository metadata plus the resolved revision, without downloading a tarball. */
export interface RepositoryResolution {
  readonly repository: RepositoryMetadata;
  readonly revision: RepositoryRevision;
  readonly empty: boolean;
}

/** Input for {@link RepositoryService.getSnapshot}. */
export interface RepositorySnapshotQuery {
  readonly owner: string;
  readonly repo: string;
  /** Optional branch, tag, or commit SHA; defaults to the repository default branch. */
  readonly ref?: string;
  /** Optional per-request GitHub token (`x-github-token`); trimmed before use. */
  readonly token?: string;
}

/** A snapshot and where it came from; `shared` joined another caller's download. */
interface LoadedSnapshot {
  readonly snapshot: RepositorySnapshotResult;
  readonly source: 'memory' | 'shared' | 'download' | 'empty';
}

/** Input for {@link RepositoryService.getFile}. */
export interface RepositoryFileQuery extends RepositorySnapshotQuery {
  /** Repository-relative file path validated by the strict path schema. */
  readonly path: string;
}

/** The resolved, bounded `Snapshot` returned to callers and cached internally. */
export interface RepositorySnapshotResult {
  readonly repository: RepositoryMetadata;
  readonly revision: RepositoryRevision;
  readonly totalFiles: number;
  readonly indexedFiles: number;
  readonly truncated: boolean;
  readonly importantFiles: readonly string[];
  readonly tree: readonly TreeNode[];
  readonly files: ReadonlyMap<string, SnapshotFileEntry>;
}

/** One file from a resolved `Snapshot`, with its retained content or omission reason. */
export interface RepositoryFile {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly fileClass: FileClass;
  readonly isManifest: boolean;
  readonly language: string | null;
  readonly isBinary: boolean;
  readonly content: string | null;
  readonly contentTruncated: boolean;
  readonly omittedReason?: 'binary' | 'too_large';
}

/** Result of {@link RepositoryService.getFile}. */
export interface RepositoryFileResult {
  readonly repository: RepositoryMetadata;
  readonly revision: RepositoryRevision;
  readonly file: RepositoryFile;
}

/** Input for {@link RepositoryService.listRevisions}. */
export interface RepositoryRevisionsQuery {
  readonly owner: string;
  readonly repo: string;
  readonly kind: RevisionKind;
  /** Branches and tags: only names that start with this. */
  readonly startsWith?: string;
  /** Commits: whose history; defaults to the default branch. */
  readonly from?: string;
  /** Optional per-request GitHub token (`x-github-token`); trimmed before use. */
  readonly token?: string;
}

/** The branches, tags or newest commits a person can open. */
export interface RepositoryRevisions {
  readonly kind: RevisionKind;
  readonly defaultBranch: string;
  readonly private: boolean;
  readonly items: readonly RevisionListItem[];
  /** The `Repository` has more than these. */
  readonly hasMore: boolean;
}

/** Input for {@link RepositoryService.getPullRequest}. */
export interface RepositoryPullQuery {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  /** Optional per-request GitHub token (`x-github-token`); trimmed before use. */
  readonly token?: string;
}

/** A pull request, and the two commits between which its changes lie. */
export interface RepositoryPull extends Omit<PullRequest, 'base'> {
  readonly private: boolean;
  /** The branch it is for. */
  readonly base: string;
  /** Where it left that branch, which is what GitHub compares it with too. */
  readonly from: string;
}

/** Input for {@link RepositoryService.compareRevisions}. */
export interface RepositoryChangesQuery {
  readonly owner: string;
  readonly repo: string;
  /** The branch, tag or commit to compare with. */
  readonly base: string;
  /** The full commit SHA that is open. */
  readonly head: string;
  /** Optional per-request GitHub token (`x-github-token`); trimmed before use. */
  readonly token?: string;
}

/** What is different at one commit, compared with another `Revision`. */
export interface RepositoryChanges {
  readonly private: boolean;
  /** How `head` stands to `base`: `ahead` when it is newer, `behind` when it is older. */
  readonly relation: CommitRelation;
  readonly base: {
    readonly sha: string;
    readonly title: string | null;
    readonly committedAt: string | null;
  };
  /**
   * The commit whose files are compared with those of `head`. It is where the two split when
   * both went on after that, so a file that only `base` got later does not look removed.
   */
  readonly from: string;
  readonly head: string;
  readonly files: readonly ChangedFile[];
  /** `false` when there are more files than could be compared or listed. */
  readonly isComplete: boolean;
}

/** Optional overrides for the byte-bounded snapshot cache (mainly for fast tests). */
export interface RepositoryServiceCacheOptions {
  readonly maxEntries?: number;
  readonly maxTotalBytes?: number;
  readonly maxEntryBytes?: number;
  readonly publicTtlMs?: number;
  readonly privateTtlMs?: number;
}

/** Injected dependencies for {@link createRepositoryService}. */
export interface RepositoryServiceOptions {
  /** Secret used to derive the private-repository cache scope; never logged. */
  readonly hmacSecret: string;
  /** Optional server GitHub token; never used to expose private repositories. */
  readonly serverToken?: string;
  /** Injectable `fetch` threaded into the Octokit adapter for offline tests. */
  readonly fetch?: GitHubClientFetch;
  /** Optional structured logger; never receives tokens or the HMAC secret. */
  readonly logger?: GitHubClientLogger;
  /** Injectable clock (epoch milliseconds) used for cache TTL decisions. */
  readonly now?: () => number;
  /** Overall GitHub request timeout in ms. Defaults to {@link DEFAULT_GITHUB_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Cache bounds and TTLs. */
  readonly cache?: RepositoryServiceCacheOptions;
  /**
   * Serve the deterministic `mock/gitg-*` lifecycle scenarios in addition to
   * `mock/gitg`. Test-only: production wiring and the app entrypoint never set
   * it, so an anonymous caller can never reach the injected slow/stuck paths.
   */
  readonly enableMockScenarios?: boolean;
}

/** The deep repositories `Interface` exposed to HTTP routes and other modules. */
export interface RepositoryService {
  getSnapshot(query: RepositorySnapshotQuery): Promise<RepositorySnapshotResult>;
  getFile(query: RepositoryFileQuery): Promise<RepositoryFileResult>;
  /** Live metadata and resolved SHA for cache lookups, without a tarball download. */
  resolveRepository(query: RepositorySnapshotQuery): Promise<RepositoryResolution>;
  /** Branches, tags or newest commits, with the default branch first. */
  listRevisions(query: RepositoryRevisionsQuery): Promise<RepositoryRevisions>;
  /** What a pull request is about, and the two commits to compare for it. */
  getPullRequest(query: RepositoryPullQuery): Promise<RepositoryPull>;
  /** Which files are new, edited, moved or removed, from the two lists of files alone. */
  compareRevisions(query: RepositoryChangesQuery): Promise<RepositoryChanges>;
}

function normalizeToken(token: string | undefined): string | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function normalizeRef(ref: string | undefined): string | null {
  if (typeof ref !== 'string') return null;
  const trimmed = ref.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** `HMAC-SHA256(secret, token)` as lowercase hex. The raw token is never retained. */
function hmacToken(secret: string, token: string): string {
  const hasher = new Bun.CryptoHasher('sha256', secret);
  hasher.update(token);
  return hasher.digest('hex');
}

/** Who may share an entry: everybody, or for a private `Repository` only its token. */
export function cacheScope(
  repository: Pick<RepositoryMetadata, 'private'>,
  callerToken: string | null,
  secret: string,
): string {
  if (!repository.private) return PUBLIC_SCOPE;
  return hmacToken(secret, callerToken ?? '');
}

/** `<owner>/<repo>@<sha>:<scope>`, all case-normalized so casing never splits an entry. */
export function cacheKey(owner: string, repo: string, sha: string | null, scope: string): string {
  return `${owner.toLowerCase()}/${repo.toLowerCase()}@${sha ?? 'null'}:${scope}`;
}

const FILE_METADATA_OVERHEAD_BYTES = 128;

/**
 * Retained snapshot size used by `lru-cache`: per-file metadata overhead plus
 * retained UTF-8 content bytes only. Discarded binary and oversized payloads
 * (`content === null`) never inflate cache accounting. Always at least `1`.
 */
function snapshotSize(result: RepositorySnapshotResult): number {
  let bytes = 0;
  for (const file of result.files.values()) {
    bytes += FILE_METADATA_OVERHEAD_BYTES + file.path.length * 2;
    if (file.content !== null) {
      bytes += Buffer.byteLength(file.content, 'utf8');
    }
  }
  return Math.max(1, bytes);
}

function withRequestedRef(
  result: RepositorySnapshotResult,
  requestedRef: string,
): RepositorySnapshotResult {
  if (result.revision.ref === requestedRef) return result;
  return {
    ...result,
    revision: {
      ref: requestedRef,
      sha: result.revision.sha,
    },
  };
}

function emptySnapshot(
  repository: RepositoryMetadata,
  revision: RepositoryRevision,
): RepositorySnapshotResult {
  return {
    repository,
    revision,
    totalFiles: 0,
    indexedFiles: 0,
    truncated: false,
    importantFiles: [],
    tree: [],
    files: new Map(),
  };
}

function toSnapshotResult(
  repository: RepositoryMetadata,
  revision: RepositoryRevision,
  snapshot: Snapshot,
): RepositorySnapshotResult {
  const files = new Map<string, SnapshotFileEntry>();
  for (const file of snapshot.files) files.set(file.path, file);

  return {
    repository,
    revision,
    totalFiles: snapshot.totalFiles,
    indexedFiles: snapshot.indexedFiles,
    truncated: snapshot.truncated,
    importantFiles: snapshot.importantFiles,
    tree: snapshot.tree,
    files,
  };
}

function omittedReasonFor(entry: SnapshotFileEntry): 'binary' | 'too_large' {
  return entry.isBinary ? 'binary' : 'too_large';
}

/**
 * Build the repositories service. The mock `Adapter` is chosen once, in
 * `selectClient`; every other code path is adapter-agnostic.
 */
export function createRepositoryService(options: RepositoryServiceOptions): RepositoryService {
  const clock = options.now ?? (() => Date.now());
  const logger = options.logger;
  const fetchImpl = options.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS;
  const serverToken = normalizeToken(options.serverToken);
  const enableMockScenarios = options.enableMockScenarios === true;
  const mockClient = createMockGitHubClient({ scenarios: enableMockScenarios });

  const cacheOptions = options.cache ?? {};
  const publicTtlMs = cacheOptions.publicTtlMs ?? PUBLIC_SNAPSHOT_TTL_MS;
  const privateTtlMs = cacheOptions.privateTtlMs ?? PRIVATE_SNAPSHOT_TTL_MS;
  const cache = createSnapshotCache<RepositorySnapshotResult>(
    {
      maxEntries: cacheOptions.maxEntries ?? SNAPSHOT_CACHE_MAX_ENTRIES,
      maxTotalBytes: cacheOptions.maxTotalBytes ?? SNAPSHOT_CACHE_MAX_TOTAL_BYTES,
      maxEntryBytes: cacheOptions.maxEntryBytes ?? SNAPSHOT_CACHE_MAX_ENTRY_BYTES,
    },
    snapshotSize,
  );
  const inFlight = new Map<string, Promise<RepositorySnapshotResult>>();

  /** The single mock/live dispatch point for the whole module. */
  function selectClient(
    owner: string,
    repo: string,
    effectiveToken: string | null,
    hasCallerToken: boolean,
  ): GitHubClient {
    if (isMockRepository(owner, repo)) return mockClient;
    if (enableMockScenarios && isMockScenarioRepository(owner, repo)) return mockClient;
    return createOctokitGitHubClient({
      ...(effectiveToken !== null ? { token: effectiveToken } : {}),
      hasCallerToken,
      ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
      ...(logger !== undefined ? { logger } : {}),
      timeoutMs,
    });
  }

  /** Resolve metadata through the selected client, enforcing private visibility. */
  async function resolveVisible(
    query: Pick<RepositorySnapshotQuery, 'owner' | 'repo' | 'token'>,
    signal: AbortSignal,
  ): Promise<{
    readonly callerToken: string | null;
    readonly client: GitHubClient;
    readonly repository: RepositoryMetadata;
  }> {
    const callerToken = normalizeToken(query.token);
    const effectiveToken = callerToken ?? serverToken;
    const client = selectClient(query.owner, query.repo, effectiveToken, callerToken !== null);

    const repository = await client.getRepository(query.owner, query.repo, { signal });

    // The server token may reach private repositories, but anonymous callers
    // must never learn that. Match GitHub's missing-repository 404 detail so
    // private vs nonexistent repos are indistinguishable.
    if (callerToken === null && repository.private) {
      throw new ApiProblemError(
        404,
        `GitHub could not find repository "${query.owner}/${query.repo}".`,
      );
    }
    return { callerToken, client, repository };
  }

  /** Resolve metadata and SHA, enforcing private visibility. */
  async function resolveIdentity(
    query: RepositorySnapshotQuery,
    signal: AbortSignal,
  ): Promise<{
    readonly callerToken: string | null;
    readonly client: GitHubClient;
    readonly repository: RepositoryMetadata;
    readonly revision: RepositoryRevision;
    readonly empty: boolean;
  }> {
    const { callerToken, client, repository } = await resolveVisible(query, signal);
    const requestedRef = normalizeRef(query.ref) ?? repository.defaultBranch;
    const revision = await client.resolveRevision(query.owner, query.repo, requestedRef, {
      signal,
    });
    return {
      callerToken,
      client,
      repository,
      revision: { ref: revision.ref, sha: revision.sha },
      empty: revision.empty,
    };
  }

  async function resolveRepository(query: RepositorySnapshotQuery): Promise<RepositoryResolution> {
    const identity = await resolveIdentity(query, AbortSignal.timeout(timeoutMs));
    return {
      repository: identity.repository,
      revision: identity.revision,
      empty: identity.empty,
    };
  }

  async function listRevisions(query: RepositoryRevisionsQuery): Promise<RepositoryRevisions> {
    const signal = AbortSignal.timeout(timeoutMs);
    const { client, repository } = await resolveVisible(query, signal);
    const { defaultBranch } = repository;
    const startsWith = normalizeRef(query.startsWith);
    const list = await client.listRevisions(
      query.owner,
      query.repo,
      query.kind === 'commit'
        ? { kind: 'commit', from: normalizeRef(query.from) ?? defaultBranch }
        : { kind: query.kind, ...(startsWith !== null && { startsWith }) },
      { signal },
    );
    // A name that gitg would refuse to open is not offered.
    const items = list.items.filter(({ ref }) => revisionRefSchema.safeParse(ref).success);
    if (query.kind === 'branch' && startsWith === null && items.length > 0) {
      // GitHub sorts by name, so the default branch can be missing from the first page.
      const first = items.find(({ ref }) => ref === defaultBranch) ?? {
        ref: defaultBranch,
        // Without its commit the branch can still be opened, so the list does not fail for it.
        sha: await client
          .resolveRevision(query.owner, query.repo, defaultBranch, { signal })
          .then(({ sha }) => sha)
          .catch(() => null),
        title: null,
        committedAt: null,
      };
      const others = items.filter(({ ref }) => ref !== defaultBranch);
      items.splice(0, items.length, first, ...others.slice(0, MAX_LISTED_NAMES - 1));
    }
    return {
      kind: query.kind,
      defaultBranch,
      private: repository.private,
      items,
      hasMore: list.hasMore,
    };
  }

  async function getPullRequest(query: RepositoryPullQuery): Promise<RepositoryPull> {
    const { owner, repo, number } = query;
    const signal = AbortSignal.timeout(timeoutMs);
    const { client, repository } = await resolveVisible(query, signal);
    const { base, ...pull } = await client.getPullRequest(owner, repo, number, { signal });
    const split = await client.findSplit(owner, repo, base.sha, pull.head.sha, { signal });
    return {
      ...pull,
      private: repository.private,
      base: base.ref,
      from: split.sha ?? base.sha,
    };
  }

  async function compareRevisions(query: RepositoryChangesQuery): Promise<RepositoryChanges> {
    const { owner, repo, head } = query;
    const signal = AbortSignal.timeout(timeoutMs);
    const { client, repository } = await resolveVisible(query, signal);
    const base = await client.resolveRevision(owner, repo, query.base, { signal });
    if (base.sha === null) throw revisionNotFound(owner, repo, query.base);
    const split = await client.findSplit(owner, repo, base.sha, head, { signal });
    const from = split.relation === 'diverged' ? (split.sha ?? base.sha) : base.sha;
    const common = {
      private: repository.private,
      relation: split.relation,
      base: { sha: base.sha, title: split.title, committedAt: split.committedAt },
      from,
      head,
    };
    if (from === head) return { ...common, files: [], isComplete: true };

    const [before, after] = await Promise.all([
      client.listFiles(owner, repo, from, { signal }),
      client.listFiles(owner, repo, head, { signal }),
    ]);
    return { ...common, ...compareFiles(before, after) };
  }

  async function loadSnapshot(query: RepositorySnapshotQuery): Promise<LoadedSnapshot> {
    // One deadline for the whole snapshot: metadata, ref resolution, tarball
    // download and extraction together stay within `timeoutMs`.
    const signal = AbortSignal.timeout(timeoutMs);
    const identity = await resolveIdentity(query, signal);
    const { callerToken, client, repository, revision } = identity;
    const resolvedRevision = revision;

    if (identity.empty) {
      logger?.debug(
        {
          owner: query.owner,
          repo: query.repo,
          ref: resolvedRevision.ref,
          private: repository.private,
        },
        'resolved empty repository revision',
      );
      return { snapshot: emptySnapshot(repository, resolvedRevision), source: 'empty' };
    }

    const scope = cacheScope(repository, callerToken, options.hmacSecret);
    const key = cacheKey(query.owner, query.repo, revision.sha, scope);
    const ttlMs = repository.private ? privateTtlMs : publicTtlMs;

    // A lifecycle scenario (slow, flaky, fail-3) is defined by reaching the
    // download, so its snapshots are never cached; a cache hit would skip the
    // very behaviour a test is waiting for.
    const cacheable = !(enableMockScenarios && isMockScenarioRepository(query.owner, query.repo));
    const cached = cacheable ? cache.get(key, clock()) : undefined;
    if (cached !== undefined) {
      logger?.debug(
        { owner: query.owner, repo: query.repo, sha: revision.sha, private: repository.private },
        'served repository snapshot from cache',
      );
      return { snapshot: withRequestedRef(cached, resolvedRevision.ref), source: 'memory' };
    }

    const pendingLoad = inFlight.get(key);
    if (pendingLoad !== undefined) {
      return {
        snapshot: withRequestedRef(await pendingLoad, resolvedRevision.ref),
        source: 'shared',
      };
    }

    const pending = (async () => {
      logger?.debug(
        {
          owner: query.owner,
          repo: query.repo,
          ref: resolvedRevision.ref,
          sha: revision.sha,
          private: repository.private,
        },
        'downloading repository snapshot',
      );
      const download = await client.downloadTarball(
        query.owner,
        query.repo,
        revision.sha ?? revision.ref,
        { signal },
      );
      const extracted = await extractTarballSnapshot(download.stream, { signal });
      return toSnapshotResult(repository, resolvedRevision, extracted);
    })()
      .then((result) => {
        if (cacheable) cache.set(key, result, clock() + ttlMs);
        return result;
      })
      .finally(() => {
        inFlight.delete(key);
      });

    inFlight.set(key, pending);
    return { snapshot: await pending, source: 'download' };
  }

  async function getSnapshot(query: RepositorySnapshotQuery): Promise<RepositorySnapshotResult> {
    return (await loadSnapshot(query)).snapshot;
  }

  async function getFile(query: RepositoryFileQuery): Promise<RepositoryFileResult> {
    const parsed = safeRelativePathSchema.safeParse(query.path);
    if (!parsed.success) {
      throw new ApiProblemError(400, 'path must be a safe repository-relative file path.');
    }

    const startedAt = performance.now();
    const { snapshot, source } = await loadSnapshot(query);
    // How often an archive is downloaded again for one more file decides whether
    // snapshots should be kept longer. A private repository is never named.
    logger?.info(
      {
        source,
        private: snapshot.repository.private,
        ...(snapshot.repository.private
          ? {}
          : { owner: query.owner, repo: query.repo, sha: snapshot.revision.sha }),
        durationMs: Math.round(performance.now() - startedAt),
      },
      'read repository file',
    );
    const entry = snapshot.files.get(parsed.data);
    if (entry === undefined) {
      throw new ApiProblemError(404, `File "${parsed.data}" was not found.`);
    }

    const name = entry.path.split('/').pop() ?? entry.path;
    const file: RepositoryFile = {
      path: entry.path,
      name,
      size: entry.size,
      fileClass: entry.fileClass,
      isManifest: entry.isManifest,
      language: entry.language,
      isBinary: entry.isBinary,
      content: entry.content,
      contentTruncated: entry.contentTruncated,
      ...(entry.content === null ? { omittedReason: omittedReasonFor(entry) } : {}),
    };

    return {
      repository: snapshot.repository,
      revision: snapshot.revision,
      file,
    };
  }

  return {
    getSnapshot,
    getFile,
    resolveRepository,
    listRevisions,
    getPullRequest,
    compareRevisions,
  };
}
