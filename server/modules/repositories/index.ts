/**
 * Public entrypoint for the repositories `Module` (ADR-0001): import only from
 * this file. Internal implementation lives under `lib/` and is private.
 */

export {
  classifyFile,
  FILE_CLASSES,
  type FileClass,
  type FileClassification,
  isManifestPath,
  languageForPath,
  MANIFEST_FILENAMES,
  SOURCE_EXTENSIONS,
} from './lib/classifier';
export {
  DEFAULT_GITHUB_TIMEOUT_MS,
  DO_NOT_RETRY_STATUSES,
  type GitHubClient,
  type GitHubClientFetch,
  type GitHubClientLogger,
  MAX_RATE_LIMIT_RETRIES,
  MAX_RATE_LIMIT_RETRY_AFTER_SECONDS,
  MAX_TARBALL_BYTES,
  type RepositoryMetadata,
  type ResolvedRevision,
  type TarballDownload,
} from './lib/github-client';
export { type ParsedGitHubRepository, parseGitHubUrl } from './lib/github-url';
export { createMockGitHubClient, isMockRepository } from './lib/mock-client';
export {
  createOctokitGitHubClient,
  type OctokitGitHubClientOptions,
} from './lib/octokit-client';
export {
  GITHUB_TOKEN_HEADER,
  type RepositoryRoutesOptions,
  repositoryFileResponseSchema,
  repositoryFileSchema,
  repositoryFilesResponseSchema,
  repositoryMetadataSchema,
  repositoryRevisionSchema,
  repositoryRoutes,
  repositoryTreeDirectoryNodeSchema,
  repositoryTreeFileNodeSchema,
  repositoryTreeNodeSchema,
  repositoryTreeResponseSchema,
} from './lib/routes';
export {
  OWNER_MAX_LENGTH,
  ownerSchema,
  REF_MAX_LENGTH,
  RELATIVE_PATH_MAX_LENGTH,
  REPO_MAX_LENGTH,
  repoNameSchema,
  revisionRefSchema,
  safeRelativePathSchema,
} from './lib/schemas';
export {
  createRepositoryService,
  PRIVATE_SNAPSHOT_TTL_MS,
  PUBLIC_SNAPSHOT_TTL_MS,
  type RepositoryFile,
  type RepositoryFileQuery,
  type RepositoryFileResult,
  type RepositoryRevision,
  type RepositoryService,
  type RepositoryServiceCacheOptions,
  type RepositoryServiceOptions,
  type RepositorySnapshotQuery,
  type RepositorySnapshotResult,
  SNAPSHOT_CACHE_MAX_ENTRIES,
  SNAPSHOT_CACHE_MAX_ENTRY_BYTES,
  SNAPSHOT_CACHE_MAX_TOTAL_BYTES,
} from './lib/service';
export {
  BINARY_SNIFF_BYTES,
  type ExtractTarballOptions,
  extractTarballSnapshot,
  MAX_COMPRESSED_BYTES,
  MAX_DECOMPRESSED_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
  NOISE_DIRECTORIES,
  type Snapshot,
  type SnapshotFileEntry,
} from './lib/tarball';
export {
  buildFileTree,
  findImportantFiles,
  IMPORTANT_FILES_LIMIT,
  type SnapshotFile,
  type TreeDirectoryNode,
  type TreeFileNode,
  type TreeNode,
} from './lib/tree';
