/**
 * Adapter entrypoint for the `GitHubClient` external `Seam`. Keeping this
 * separate from `index.ts` avoids a giant barrel while letting callers and
 * seam tests access both adapters (`OctokitGitHubClient` and `MockGitHubClient`)
 * without importing private `lib/` internals.
 */

export {
  type CommitFiles,
  DEFAULT_GITHUB_TIMEOUT_MS,
  DO_NOT_RETRY_STATUSES,
  type GitHubClient,
  type GitHubClientFetch,
  type GitHubClientLogger,
  type GitHubRequestOptions,
  MAX_FILE_LIST_BYTES,
  MAX_MATCHING_REFS_BYTES,
  MAX_RATE_LIMIT_RETRIES,
  MAX_RATE_LIMIT_RETRY_AFTER_SECONDS,
  MAX_TARBALL_BYTES,
  type RepositoryMetadata,
  type ResolvedRevision,
  type TarballDownload,
} from './lib/github-client';
export {
  createMockGitHubClient,
  isMockRepository,
  MOCK_COMMITS,
  MOCK_MAIN_SHA,
  MOCK_UPSTREAM_MARKER,
} from './lib/mock-client';
export {
  createOctokitGitHubClient,
  type OctokitGitHubClientOptions,
} from './lib/octokit-client';
