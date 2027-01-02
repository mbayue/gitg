/**
 * Production/test `GitHubClient` `Adapter` built on official `@octokit/rest`
 * composed with `@octokit/plugin-retry` and `@octokit/plugin-throttling`.
 *
 * All network access flows through an injectable `fetch` (`request.fetch`), so
 * unit and HTTP integration tests stay 100% offline. Every upstream failure is
 * normalized to a sanitized RFC 9457 `ApiProblemError`.
 */

import { retry } from '@octokit/plugin-retry';
import { throttling } from '@octokit/plugin-throttling';
import { Octokit } from '@octokit/rest';
import { ApiProblemError } from '@server/lib/http/problem';
import {
  type CommitFile,
  type CommitFiles,
  type CommitRelation,
  type CommitSplit,
  DEFAULT_GITHUB_TIMEOUT_MS,
  DO_NOT_RETRY_STATUSES,
  type GitHubClient,
  type GitHubClientFetch,
  type GitHubClientLogger,
  type GitHubRequestOptions,
  MAX_FILE_LIST_BYTES,
  MAX_LISTED_COMMITS,
  MAX_LISTED_NAMES,
  MAX_MATCHING_REFS_BYTES,
  MAX_RATE_LIMIT_RETRIES,
  MAX_RATE_LIMIT_RETRY_AFTER_SECONDS,
  MAX_TARBALL_BYTES,
  type PullRequest,
  type RepositoryMetadata,
  type ResolvedRevision,
  type RevisionList,
  type RevisionListItem,
  type RevisionListQuery,
  type TarballDownload,
} from './github-client';
import { mapGitHubError, pullNotFound, revisionNotFound, upstreamStatus } from './github-errors';

const ThrottledOctokit = Octokit.plugin(retry, throttling);

const DEFAULT_RETRY_AFTER_BASE_VALUE_MS = 1_000;

const NOOP = (): undefined => undefined;

/** Silences Octokit's console-backed internal logger in favor of our own. */
const SILENT_OCTOKIT_LOG = { debug: NOOP, info: NOOP, warn: NOOP, error: NOOP };

export interface OctokitGitHubClientOptions {
  /** Optional GitHub token; when absent GitHub is queried unauthenticated. */
  readonly token?: string;
  /**
   * Whether `token` came from the caller (`x-github-token`) rather than a
   * server-configured fallback token. Defaults to `true` when `token` is set.
   */
  readonly hasCallerToken?: boolean;
  /** Injectable fetch used for every request (Octokit `request.fetch`). */
  readonly fetch?: GitHubClientFetch;
  /** Optional structured logger; never receives tokens or raw upstream bodies. */
  readonly logger?: GitHubClientLogger;
  /** Overall per-call timeout in ms. Defaults to {@link DEFAULT_GITHUB_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Base value (ms) multiplied into retry backoff. Injectable for fast tests. */
  readonly retryAfterBaseValue?: number;
}

function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function readString(
  record: Readonly<Record<string, unknown>>,
  key: string,
  fallback: string,
): string {
  const value = record[key];
  return typeof value === 'string' ? value : fallback;
}

function readOptionalString(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

function readNumber(record: Readonly<Record<string, unknown>>, key: string): number {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function readBoolean(
  record: Readonly<Record<string, unknown>>,
  key: string,
  fallback: boolean,
): boolean {
  const value = record[key];
  return typeof value === 'boolean' ? value : fallback;
}

function readStringArray(record: Readonly<Record<string, unknown>>, key: string): string[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function toRepositoryMetadata(owner: string, repo: string, data: unknown): RepositoryMetadata {
  const record = toRecord(data);
  const licenseRecord = toRecord(record.license);
  const license =
    readOptionalString(licenseRecord, 'spdx_id') ?? readOptionalString(licenseRecord, 'name');

  return {
    owner,
    repo,
    fullName: readString(record, 'full_name', `${owner}/${repo}`),
    url: readString(record, 'html_url', `https://github.com/${owner}/${repo}`),
    description: readOptionalString(record, 'description'),
    defaultBranch: readString(record, 'default_branch', 'main'),
    private: readBoolean(record, 'private', false),
    stars: readNumber(record, 'stargazers_count'),
    forks: readNumber(record, 'forks_count'),
    language: readOptionalString(record, 'language'),
    topics: readStringArray(record, 'topics'),
    license,
    createdAt: readString(record, 'created_at', ''),
    updatedAt: readString(record, 'updated_at', ''),
  };
}

/** An entry of GitHub's list of branches or tags. */
function toNamedRevision(data: unknown): RevisionListItem {
  const record = toRecord(data);
  return {
    ref: readString(record, 'name', ''),
    sha: readOptionalString(toRecord(record.commit), 'sha'),
    title: null,
    committedAt: null,
  };
}

/** An entry of GitHub's search by prefix, which names the full ref. */
function toMatchingRevision(data: unknown, prefix: string): RevisionListItem {
  const record = toRecord(data);
  const object = toRecord(record.object);
  const ref = readString(record, 'ref', '');
  return {
    ref: ref.startsWith(prefix) ? ref.slice(prefix.length) : '',
    // An annotated tag points at a tag object, whose SHA is not a commit.
    sha: object.type === 'commit' ? readOptionalString(object, 'sha') : null,
    title: null,
    committedAt: null,
  };
}

/** The first line of the message of a commit, and when it was made. */
function describeCommit(data: unknown): { title: string; committedAt: string | null } {
  const commit = toRecord(toRecord(data).commit);
  return {
    title: readString(commit, 'message', '').split('\n', 1)[0]?.trim() ?? '',
    committedAt: readOptionalString(toRecord(commit.committer), 'date'),
  };
}

function toCommitRevision(data: unknown): RevisionListItem {
  const sha = readString(toRecord(data), 'sha', '');
  return { ref: sha, sha, ...describeCommit(data) };
}

const FULL_SHA = /^[0-9a-f]{40}$/;

function toPullRequest(data: unknown): PullRequest | null {
  const record = toRecord(data);
  const { number } = record;
  const base = toRecord(record.base);
  const head = toRecord(record.head);
  const baseSha = readString(base, 'sha', '');
  const headSha = readString(head, 'sha', '');
  if (typeof number !== 'number' || !FULL_SHA.test(baseSha) || !FULL_SHA.test(headSha)) return null;
  const state =
    record.merged === true
      ? 'merged'
      : record.state === 'closed'
        ? 'closed'
        : record.draft === true
          ? 'draft'
          : 'open';
  // A fork that is gone has no repository any more, but its branch keeps the owner in its label.
  const isOwn =
    toRecord(head.repo).id !== undefined && toRecord(head.repo).id === toRecord(base.repo).id;
  return {
    number,
    title: readString(record, 'title', ''),
    state,
    base: { ref: readString(base, 'ref', ''), sha: baseSha },
    head: { ref: readString(head, isOwn ? 'ref' : 'label', ''), sha: headSha },
  };
}

/** What GitHub calls `status` in a comparison. */
const RELATIONS: ReadonlyMap<unknown, CommitRelation> = new Map(
  (['identical', 'ahead', 'behind', 'diverged'] as const).map((relation) => [relation, relation]),
);

// Bound the work of ranking and matching even if the upstream tree exceeds GitHub's limit.
const MAX_TREE_ENTRIES = 100_000;
/** Git's modes for a file, with and without the right to run it. */
const FILE_MODES: ReadonlySet<unknown> = new Set(['100644', '100755']);

/** A regular file in a list of GitHub; folders, symlinks and submodules are `null`. */
function toCommitFile(data: unknown): CommitFile | null {
  const record = toRecord(data);
  const path = readString(record, 'path', '');
  const blob = readString(record, 'sha', '');
  const isFile = record.type === 'blob' && FILE_MODES.has(record.mode);
  return isFile && path !== '' && blob !== '' ? { path, blob } : null;
}

function toRevisionList(
  entries: readonly unknown[],
  limit: number,
  toItem: (entry: unknown) => RevisionListItem,
): RevisionList {
  return {
    items: entries
      .slice(0, limit)
      .map(toItem)
      .filter(({ ref }) => ref !== ''),
    hasMore: entries.length >= limit,
  };
}

function parseContentLength(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return null;
}

function toReadableStream(data: unknown): ReadableStream<Uint8Array> | null {
  if (
    data !== null &&
    typeof data === 'object' &&
    typeof (data as ReadableStream<Uint8Array>).getReader === 'function'
  ) {
    return data as ReadableStream<Uint8Array>;
  }
  return null;
}

/** Reads a JSON body, or `undefined` when it is longer than `maxBytes`. */
async function readBoundedJson(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of stream) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) return undefined;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Discards an oversized response body so it is never buffered or extracted. */
async function discardStream(stream: ReadableStream<Uint8Array> | null): Promise<void> {
  if (stream === null) return;
  try {
    await stream.cancel();
  } catch {
    // The response is being discarded; a cancellation failure is irrelevant.
  }
}

/**
 * Builds an Octokit-backed `GitHubClient`. Throttling retries only short
 * secondary/primary rate limits (`<= 5s`, max 2 retries); `plugin-retry` never
 * retries `409` (empty repo) or `429` (rate limit).
 */
export function createOctokitGitHubClient(options: OctokitGitHubClientOptions = {}): GitHubClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS;
  const retryAfterBaseValue = options.retryAfterBaseValue ?? DEFAULT_RETRY_AFTER_BASE_VALUE_MS;
  const hasCallerToken = options.hasCallerToken ?? Boolean(options.token);
  const errorMapOptions = { hasCallerToken };
  const { logger } = options;

  // Octokit's built-in logger defaults to `console.warn`/`console.error`; route
  // it to no-ops so request lines never reach stdout, and keep our own
  // structured diagnostics on the injected `logger` instead.
  const octokit = new ThrottledOctokit({
    log: SILENT_OCTOKIT_LOG,
    ...(options.token ? { auth: options.token } : {}),
    request: {
      log: SILENT_OCTOKIT_LOG,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    },
    throttle: {
      onRateLimit: (retryAfter, _options, _octokit, retryCount) =>
        retryAfter <= MAX_RATE_LIMIT_RETRY_AFTER_SECONDS && retryCount < MAX_RATE_LIMIT_RETRIES,
      onSecondaryRateLimit: (retryAfter, _options, _octokit, retryCount) =>
        retryAfter <= MAX_RATE_LIMIT_RETRY_AFTER_SECONDS && retryCount < MAX_RATE_LIMIT_RETRIES,
      retryAfterBaseValue,
    },
    retry: {
      doNotRetry: [...DO_NOT_RETRY_STATUSES],
      retries: MAX_RATE_LIMIT_RETRIES,
      retryAfterBaseValue,
    },
  });

  function requestSignal(requestOptions?: GitHubRequestOptions): AbortSignal {
    return requestOptions?.signal ?? AbortSignal.timeout(timeoutMs);
  }

  async function getRepository(
    owner: string,
    repo: string,
    requestOptions?: GitHubRequestOptions,
  ): Promise<RepositoryMetadata> {
    const context = `repository "${owner}/${repo}"`;
    try {
      const response = await octokit.rest.repos.get({
        owner,
        repo,
        request: { signal: requestSignal(requestOptions) },
      });
      logger?.debug({ owner, repo }, 'fetched GitHub repository metadata');
      return toRepositoryMetadata(owner, repo, response.data);
    } catch (error) {
      throw mapGitHubError(error, context, errorMapOptions);
    }
  }

  async function resolveRevision(
    owner: string,
    repo: string,
    ref?: string,
    requestOptions?: GitHubRequestOptions,
  ): Promise<ResolvedRevision> {
    const context = `revision in "${owner}/${repo}"`;

    let targetRef = ref?.trim() ?? '';
    if (targetRef.length === 0) {
      const metadata = await getRepository(owner, repo, requestOptions);
      targetRef = metadata.defaultBranch;
    }

    try {
      const response = await octokit.rest.repos.getCommit({
        owner,
        repo,
        ref: targetRef,
        request: { signal: requestSignal(requestOptions) },
      });
      const sha = readOptionalString(toRecord(response.data), 'sha');
      if (sha === null) {
        throw new ApiProblemError(502, `GitHub did not return a commit SHA for ${context}.`);
      }
      return { ref: targetRef, sha, empty: false };
    } catch (error) {
      if (error instanceof ApiProblemError) throw error;

      const status = upstreamStatus(error);
      if (status === 409) {
        return { ref: targetRef, sha: null, empty: true };
      }
      if (status === 404 || status === 422) {
        throw revisionNotFound(owner, repo, targetRef, error);
      }
      throw mapGitHubError(error, context, errorMapOptions);
    }
  }

  async function listRevisions(
    owner: string,
    repo: string,
    query: RevisionListQuery,
    requestOptions?: GitHubRequestOptions,
  ): Promise<RevisionList> {
    const base = { owner, repo, request: { signal: requestSignal(requestOptions) } };
    try {
      if (query.kind === 'commit') {
        const { data } = await octokit.rest.repos.listCommits({
          ...base,
          sha: query.from,
          per_page: MAX_LISTED_COMMITS,
        });
        return toRevisionList(data, MAX_LISTED_COMMITS, toCommitRevision);
      }
      if (query.startsWith !== undefined) {
        const { startsWith } = query;
        const prefix = query.kind === 'branch' ? 'heads/' : 'tags/';
        const response = await octokit.rest.git.listMatchingRefs({
          ...base,
          request: { ...base.request, parseSuccessResponseBody: false },
          // A slash at the end is no part of a name yet, so it is checked here.
          ref: `${prefix}${startsWith.replace(/\/+$/, '')}`,
        });
        const stream = toReadableStream(response.data);
        const body = stream === null ? [] : await readBoundedJson(stream, MAX_MATCHING_REFS_BYTES);
        if (body === undefined) return { items: [], hasMore: true };
        const refs: readonly unknown[] = Array.isArray(body) ? body : [];
        const named = refs.filter((entry) =>
          readString(toRecord(entry), 'ref', '').startsWith(`refs/${prefix}${startsWith}`),
        );
        return toRevisionList(named, MAX_LISTED_NAMES, (entry) =>
          toMatchingRevision(entry, `refs/${prefix}`),
        );
      }
      const page = { ...base, per_page: MAX_LISTED_NAMES };
      const { data } =
        query.kind === 'branch'
          ? await octokit.rest.repos.listBranches(page)
          : await octokit.rest.repos.listTags(page);
      return toRevisionList(data, MAX_LISTED_NAMES, toNamedRevision);
    } catch (error) {
      const status = upstreamStatus(error);
      // An empty `Repository` has nothing to list.
      if (status === 409) return { items: [], hasMore: false };
      if (query.kind === 'commit' && (status === 404 || status === 422)) {
        throw revisionNotFound(owner, repo, query.from, error);
      }
      throw mapGitHubError(error, `revisions of "${owner}/${repo}"`, errorMapOptions);
    }
  }

  async function getPullRequest(
    owner: string,
    repo: string,
    number: number,
    requestOptions?: GitHubRequestOptions,
  ): Promise<PullRequest> {
    try {
      const { data } = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: number,
        request: { signal: requestSignal(requestOptions) },
      });
      const pull = toPullRequest(data);
      if (pull === null) {
        throw new ApiProblemError(
          502,
          `GitHub sent no usable pull request #${number} of "${owner}/${repo}".`,
        );
      }
      return pull;
    } catch (error) {
      if (error instanceof ApiProblemError) throw error;
      if (upstreamStatus(error) === 404) throw pullNotFound(owner, repo, number, error);
      throw mapGitHubError(error, `pull request #${number} of "${owner}/${repo}"`, errorMapOptions);
    }
  }

  async function findSplit(
    owner: string,
    repo: string,
    first: string,
    second: string,
    requestOptions?: GitHubRequestOptions,
  ): Promise<CommitSplit> {
    try {
      const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
        owner,
        repo,
        basehead: `${first}...${second}`,
        // The first page also has the patches of 300 files, which nothing here reads.
        page: 2,
        per_page: 1,
        request: { signal: requestSignal(requestOptions) },
      });
      const record = toRecord(data);
      const relation = RELATIONS.get(record.status);
      const sha = readOptionalString(toRecord(record.merge_base_commit), 'sha');
      if (relation === undefined || sha === null) {
        throw new ApiProblemError(502, `GitHub did not compare two commits of "${owner}/${repo}".`);
      }
      return { relation, sha, ...describeCommit(record.base_commit) };
    } catch (error) {
      if (error instanceof ApiProblemError) throw error;
      // GitHub answers the same for two histories that share no commit.
      if (upstreamStatus(error) === 404) {
        return { relation: 'unrelated', sha: null, title: null, committedAt: null };
      }
      throw mapGitHubError(error, `a comparison in "${owner}/${repo}"`, errorMapOptions);
    }
  }

  async function listFiles(
    owner: string,
    repo: string,
    sha: string,
    requestOptions?: GitHubRequestOptions,
  ): Promise<CommitFiles> {
    try {
      const response = await octokit.rest.git.getTree({
        owner,
        repo,
        tree_sha: sha,
        recursive: '1',
        request: { parseSuccessResponseBody: false, signal: requestSignal(requestOptions) },
      });
      const stream = toReadableStream(response.data);
      const body = stream === null ? undefined : await readBoundedJson(stream, MAX_FILE_LIST_BYTES);
      if (body === undefined) {
        throw new ApiProblemError(
          502,
          `GitHub sent no usable list of files of "${owner}/${repo}".`,
        );
      }
      const { tree, truncated } = toRecord(body);
      const entries: readonly unknown[] = Array.isArray(tree) ? tree : [];
      return {
        files: entries
          .slice(0, MAX_TREE_ENTRIES)
          .map(toCommitFile)
          .filter((file) => file !== null),
        isComplete: truncated !== true && entries.length <= MAX_TREE_ENTRIES,
      };
    } catch (error) {
      if (error instanceof ApiProblemError) throw error;
      const status = upstreamStatus(error);
      if (status === 404 || status === 422) throw revisionNotFound(owner, repo, sha, error);
      throw mapGitHubError(error, `the files of "${owner}/${repo}"`, errorMapOptions);
    }
  }

  async function downloadTarball(
    owner: string,
    repo: string,
    ref: string,
    requestOptions?: GitHubRequestOptions,
  ): Promise<TarballDownload> {
    const context = `repository archive "${owner}/${repo}@${ref}"`;

    try {
      const response = await octokit.rest.repos.downloadTarballArchive({
        owner,
        repo,
        ref,
        request: { parseSuccessResponseBody: false, signal: requestSignal(requestOptions) },
      });

      const contentLength = parseContentLength(response.headers['content-length']);
      if (contentLength !== null && contentLength > MAX_TARBALL_BYTES) {
        await discardStream(toReadableStream(response.data));
        throw new ApiProblemError(413, 'The repository archive exceeds the 100 MB size limit.');
      }

      const stream = toReadableStream(response.data);
      if (stream === null) {
        throw new ApiProblemError(502, 'GitHub returned an empty archive response.');
      }

      logger?.debug({ owner, repo, ref, contentLength }, 'streamed GitHub repository archive');
      return { stream, contentLength };
    } catch (error) {
      throw mapGitHubError(error, context, errorMapOptions);
    }
  }

  return {
    getRepository,
    resolveRevision,
    listRevisions,
    getPullRequest,
    findSplit,
    listFiles,
    downloadTarball,
  };
}
