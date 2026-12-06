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
export { type ParsedGitHubRepository, parseGitHubUrl } from './lib/github-url';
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
