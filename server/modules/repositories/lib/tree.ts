import { classifyFile, type FileClass } from './classifier';

/** Metadata for one repository file after archive extraction (no content). */
export interface SnapshotFile {
  readonly path: string;
  readonly size: number;
  readonly isBinary: boolean;
  readonly contentTruncated: boolean;
}

export interface TreeFileNode {
  readonly type: 'file';
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly fileClass: FileClass;
  readonly isManifest: boolean;
  readonly language: string | null;
  readonly isBinary: boolean;
  readonly contentTruncated: boolean;
}

export interface TreeDirectoryNode {
  readonly type: 'directory';
  readonly name: string;
  readonly path: string;
  readonly children: TreeNode[];
}

export type TreeNode = TreeFileNode | TreeDirectoryNode;

export const IMPORTANT_FILES_LIMIT = 20;

const CLASS_BASE_SCORE: Readonly<Record<FileClass, number>> = {
  entry: 800,
  source: 700,
  test: 300,
  config: 400,
  doc: 350,
  asset: 0,
  other: 100,
};

function compareNames(a: { readonly name: string }, b: { readonly name: string }): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

function comparePaths(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Deterministic importance score: manifests dominate, then entry points and
 * source code, then configs/docs/tests, then other, then assets; shallower
 * paths win ties, and equal scores fall back to lexicographic path order.
 */
function importanceScore(file: SnapshotFile): number {
  const { fileClass, isManifest } = classifyFile(file.path);
  const base = isManifest ? 1000 : CLASS_BASE_SCORE[fileClass];
  const depth = file.path.split('/').length - 1;
  return base + Math.max(0, 20 - depth);
}

/** The deterministic top-20 important file paths for a snapshot. */
export function findImportantFiles(files: readonly SnapshotFile[]): string[] {
  return files
    .map((file) => ({ path: file.path, score: importanceScore(file) }))
    .sort((a, b) => b.score - a.score || comparePaths(a.path, b.path))
    .slice(0, IMPORTANT_FILES_LIMIT)
    .map((entry) => entry.path);
}

interface DirectoryBuilder {
  readonly name: string;
  readonly path: string;
  readonly directories: Map<string, DirectoryBuilder>;
  readonly files: TreeFileNode[];
}

function createDirectory(name: string, path: string): DirectoryBuilder {
  return { name, path, directories: new Map(), files: [] };
}

function childPath(parent: DirectoryBuilder, segment: string): string {
  return parent.path.length === 0 ? segment : `${parent.path}/${segment}`;
}

function insertFile(root: DirectoryBuilder, file: SnapshotFile): void {
  const segments = file.path.split('/');
  const name = segments.pop();
  if (name === undefined || name.length === 0) return;

  let directory = root;
  for (const segment of segments) {
    let child = directory.directories.get(segment);
    if (child === undefined) {
      child = createDirectory(segment, childPath(directory, segment));
      directory.directories.set(segment, child);
    }
    directory = child;
  }

  const classification = classifyFile(file.path);
  directory.files.push({
    type: 'file',
    name,
    path: file.path,
    size: file.size,
    fileClass: classification.fileClass,
    isManifest: classification.isManifest,
    language: classification.language,
    isBinary: file.isBinary,
    contentTruncated: file.contentTruncated,
  });
}

function toNodes(directory: DirectoryBuilder): TreeNode[] {
  const directories = [...directory.directories.values()].sort(compareNames).map(
    (child): TreeDirectoryNode => ({
      type: 'directory',
      name: child.name,
      path: child.path,
      children: toNodes(child),
    }),
  );

  const files = [...directory.files].sort(compareNames);

  return [...directories, ...files];
}

/**
 * Build a nested tree from a flat snapshot file list. Directories sort before
 * files and each group sorts lexicographically by name; file nodes carry
 * deterministic classification plus size and content flags.
 */
export function buildFileTree(files: readonly SnapshotFile[]): TreeNode[] {
  const root = createDirectory('', '');

  for (const file of files) {
    insertFile(root, file);
  }

  return toNodes(root);
}
