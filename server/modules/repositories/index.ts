/**
 * Public entrypoint for the repositories `Module` (ADR-0001): import only from
 * root entrypoints (`index.ts` or `github-client.ts`). Internal implementation
 * lives under `lib/` and is private.
 */

export {
  type ChangedFile,
  compareFiles,
  FILE_CHANGES,
  type FileChange,
  shownPaths,
} from './lib/changes';
export { changesRoutes, type RepositoryChangesBody } from './lib/changes-route';
export {
  classifyFile,
  FILE_CLASSES,
  type FileClass,
  type FileClassification,
  isManifestPath,
  languageForPath,
} from './lib/classifier';
export type { GitHubClientFetch } from './lib/github-client';
export { type ParsedGitHubRepository, parseGitHubUrl } from './lib/github-url';
export { isMockRepository, MOCK_COMMITS } from './lib/mock-client';
export { pullRoutes, type RepositoryPullBody } from './lib/pull-route';
export { type RepositoryRevisionsBody, revisionRoutes } from './lib/revisions-route';
export {
  GITHUB_TOKEN_HEADER,
  problem,
  type RepositoryRoutesOptions,
  repositoryFileResponseSchema,
  repositoryFileSchema,
  repositoryRoutes,
  withIsolationHeaders,
} from './lib/routes';
export {
  commitShaSchema,
  ownerSchema,
  repoNameSchema,
  revisionRefSchema,
  safeRelativePathSchema,
} from './lib/schemas';
export {
  createRepositoryService,
  PRIVATE_SNAPSHOT_TTL_MS,
  PUBLIC_SNAPSHOT_TTL_MS,
  type RepositoryChanges,
  type RepositoryChangesQuery,
  type RepositoryFile,
  type RepositoryFileQuery,
  type RepositoryFileResult,
  type RepositoryResolution,
  type RepositoryRevision,
  type RepositoryRevisions,
  type RepositoryRevisionsQuery,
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
  type ExtractTarballOptions,
  extractTarballSnapshot,
  MAX_ARCHIVE_ENTRIES,
  type Snapshot,
  type SnapshotFileEntry,
} from './lib/tarball';
export {
  buildFileTree,
  findImportantFiles,
  type SnapshotFile,
  type TreeDirectoryNode,
  type TreeFileNode,
  type TreeNode,
} from './lib/tree';
