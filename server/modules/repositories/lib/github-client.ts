/**
 * The single external `GitHubClient` `Seam` for the repositories `Module`.
 *
 * Exactly two real `Adapter`s implement it: the production/test
 * `OctokitGitHubClient` (`lib/octokit-client.ts`) and the deterministic
 * `MockGitHubClient` (`lib/mock-client.ts`). Downstream code depends only on
 * these normalized types, never on Octokit response shapes.
 */

/** Normalized repository metadata independent of the upstream API shape. */
export interface RepositoryMetadata {
  readonly owner: string;
  readonly repo: string;
  readonly fullName: string;
  readonly url: string;
  readonly description: string | null;
  readonly defaultBranch: string;
  readonly private: boolean;
  readonly stars: number;
  readonly forks: number;
  readonly language: string | null;
  readonly topics: readonly string[];
  readonly license: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * A `Revision` resolved to an immutable commit SHA. `empty` is `true` for an
 * empty `Repository` (GitHub responds `409` on `getCommit`), in which case
 * `sha` is `null`.
 */
export interface ResolvedRevision {
  readonly ref: string;
  readonly sha: string | null;
  readonly empty: boolean;
}

/** A streaming `.tar.gz` download plus the optional declared content length. */
export interface TarballDownload {
  readonly stream: ReadableStream<Uint8Array>;
  readonly contentLength: number | null;
}

/** What a `Revision` can be picked from. */
export const REVISION_KINDS = ['branch', 'tag', 'commit'] as const;
export type RevisionKind = (typeof REVISION_KINDS)[number];

/** Which `Revision`s to list. */
export type RevisionListQuery =
  | {
      readonly kind: 'branch' | 'tag';
      /** Only names that start with this. */
      readonly startsWith?: string;
    }
  | {
      readonly kind: 'commit';
      /** The branch, tag or commit whose history is listed, newest first. */
      readonly from: string;
    };

/** One branch, tag or commit a person can open. */
export interface RevisionListItem {
  /** The name of the branch or tag, or the full commit SHA. */
  readonly ref: string;
  /** The commit it stands for; `null` when GitHub did not say. */
  readonly sha: string | null;
  /** The first line of the commit message; `null` for a branch or tag. */
  readonly title: string | null;
  readonly committedAt: string | null;
}

export interface RevisionList {
  readonly items: readonly RevisionListItem[];
  /** GitHub has more than these. */
  readonly hasMore: boolean;
}

/** How two commits stand to each other, seen from the second one. */
export const COMMIT_RELATIONS = ['identical', 'ahead', 'behind', 'diverged', 'unrelated'] as const;
export type CommitRelation = (typeof COMMIT_RELATIONS)[number];

/** Where two commits of a `Repository` split, and what the first of them is. */
export interface CommitSplit {
  readonly relation: CommitRelation;
  /** The newest commit that both histories have; `null` when they share none. */
  readonly sha: string | null;
  /** The first line of the message of the first commit, and when it was made. */
  readonly title: string | null;
  readonly committedAt: string | null;
}

export const PULL_STATES = ['open', 'draft', 'merged', 'closed'] as const;
export type PullState = (typeof PULL_STATES)[number];

/** A pull request. Its title and branch names were written by strangers. */
export interface PullRequest {
  readonly number: number;
  readonly title: string;
  readonly state: PullState;
  /** The branch it is for, and the commit that branch was at. */
  readonly base: { readonly ref: string; readonly sha: string };
  /** The branch it comes from, with the owner in front when that is a fork, and its newest commit. */
  readonly head: { readonly ref: string; readonly sha: string };
}

/** One file at a commit, without its contents. */
export interface CommitFile {
  readonly path: string;
  /** The blob SHA: two files with the same one have the same contents. */
  readonly blob: string;
}

export interface CommitFiles {
  readonly files: readonly CommitFile[];
  /** `false` when GitHub left some out, because there are too many. */
  readonly isComplete: boolean;
}

/** Optional per-call request controls threaded across the `GitHubClient` seam. */
export interface GitHubRequestOptions {
  /** Shared abort signal bounding an entire ingestion lifecycle. */
  readonly signal?: AbortSignal;
}

/** The narrow external seam: metadata, revisions, file lists, and streaming archives. */
export interface GitHubClient {
  getRepository(
    owner: string,
    repo: string,
    options?: GitHubRequestOptions,
  ): Promise<RepositoryMetadata>;
  resolveRevision(
    owner: string,
    repo: string,
    ref?: string,
    options?: GitHubRequestOptions,
  ): Promise<ResolvedRevision>;
  listRevisions(
    owner: string,
    repo: string,
    query: RevisionListQuery,
    options?: GitHubRequestOptions,
  ): Promise<RevisionList>;
  getPullRequest(
    owner: string,
    repo: string,
    number: number,
    options?: GitHubRequestOptions,
  ): Promise<PullRequest>;
  /** Both are full commit SHAs. */
  findSplit(
    owner: string,
    repo: string,
    first: string,
    second: string,
    options?: GitHubRequestOptions,
  ): Promise<CommitSplit>;
  /** Every regular file at a commit, in the order of GitHub. */
  listFiles(
    owner: string,
    repo: string,
    sha: string,
    options?: GitHubRequestOptions,
  ): Promise<CommitFiles>;
  downloadTarball(
    owner: string,
    repo: string,
    ref: string,
    options?: GitHubRequestOptions,
  ): Promise<TarballDownload>;
}

/** Injectable `fetch`, matching the platform signature (Octokit `request.fetch`). */
export type GitHubClientFetch = typeof fetch;

/**
 * Minimal structured logger the adapters use for diagnostics. A `pino.Logger`
 * satisfies it structurally, so the app logger can be injected directly.
 */
export interface GitHubClientLogger {
  debug(fields: Record<string, unknown>, message?: string): void;
  info(fields: Record<string, unknown>, message?: string): void;
  warn(fields: Record<string, unknown>, message?: string): void;
}

/** Default overall ingestion timeout (ms) applied to every upstream call. */
export const DEFAULT_GITHUB_TIMEOUT_MS = 120_000;

/** Hard cap on the compressed archive response (100 MiB), enforced before buffering. */
export const MAX_TARBALL_BYTES = 100 * 1024 * 1024;

/** Only auto-retry a rate limit when the suggested wait is at most this many seconds. */
export const MAX_RATE_LIMIT_RETRY_AFTER_SECONDS = 5;

/** Branches or tags in one list; GitHub's largest page. */
export const MAX_LISTED_NAMES = 100;

/** GitHub sends every matching name at once; a longer answer is not read to its end. */
export const MAX_MATCHING_REFS_BYTES = 1024 * 1024;

/** GitHub stops a list of files at about half of this; a longer answer is not read to its end. */
export const MAX_FILE_LIST_BYTES = 16 * 1024 * 1024;

/** Commits in one list. */
export const MAX_LISTED_COMMITS = 30;

/** Maximum retry attempts for throttling and the retry plugin. */
export const MAX_RATE_LIMIT_RETRIES = 2;

/**
 * Statuses `@octokit/plugin-retry` must never retry. `409` (empty repository)
 * and `429` (rate limit) are the important additions over the plugin default;
 * `403`/`404`/`422` cover permission, missing ref, and unprocessable ref.
 */
export const DO_NOT_RETRY_STATUSES: readonly number[] = [400, 401, 403, 404, 409, 422, 429, 451];
