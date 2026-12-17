import type { StoredGraphNode } from '@/api/contracts';
import type { ParsedGraph } from './data';
import { hubDegree } from './focus';

/**
 * Pure directory tree model built from the real `ParsedGraph` file nodes.
 * Supports arbitrary repository layouts, search filtering, blast-radius-only
 * filtering, ancestor expansion, and flat row projection for fast virtualized
 * rendering on large (10,000-file) repositories.
 */

export interface FileTreeFile {
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly dir: string;
  readonly community: number | undefined;
  readonly fileClass: string | undefined;
  readonly degree: number;
  readonly importsIn: number;
  readonly importsOut: number;
}

export interface FileTreeFolder {
  readonly name: string;
  readonly path: string;
  readonly folders: readonly FileTreeFolder[];
  readonly files: readonly FileTreeFile[];
  readonly fileCount: number;
  readonly descendantIds: ReadonlySet<string>;
}

export interface FileTreeModel {
  readonly root: FileTreeFolder;
  readonly rootLabel: string;
  readonly totalFiles: number;
  readonly allFolderPaths: readonly string[];
}

export type FlatTreeRow =
  | {
      readonly kind: 'folder';
      readonly key: string;
      readonly depth: number;
      readonly folder: FileTreeFolder;
      readonly isOpen: boolean;
      readonly visibleCount: number;
    }
  | {
      readonly kind: 'file';
      readonly key: string;
      readonly depth: number;
      readonly file: FileTreeFile;
    };

interface MutableFolder {
  readonly name: string;
  readonly path: string;
  readonly folders: Map<string, MutableFolder>;
  readonly files: FileTreeFile[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Builds a sorted collapsible directory tree from every `file` node in `graph`. */
export function buildFileTree(graph: ParsedGraph, repoName = 'repository'): FileTreeModel {
  const root: MutableFolder = {
    name: repoName,
    path: '',
    folders: new Map(),
    files: [],
  };

  let totalFiles = 0;
  for (const node of graph.nodes) {
    if (node.attributes.kind !== 'file') continue;
    totalFiles += 1;
    const rawPath = node.attributes.path;
    const parts = rawPath.split('/').filter((segment) => segment.length > 0);
    const name = parts.at(-1) ?? node.attributes.label;
    const dir = parts.slice(0, -1).join('/');

    let current = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i] ?? '';
      prefix = prefix.length > 0 ? `${prefix}/${seg}` : seg;
      let next = current.folders.get(seg);
      if (next === undefined) {
        next = {
          name: seg,
          path: prefix,
          folders: new Map(),
          files: [],
        };
        current.folders.set(seg, next);
      }
      current = next;
    }

    current.files.push({
      key: node.key,
      name,
      path: rawPath,
      dir,
      community: node.attributes.community,
      fileClass: node.attributes.fileClass,
      degree: hubDegree(node),
      importsIn: node.attributes.importsIn ?? 0,
      importsOut: node.attributes.importsOut ?? 0,
    });
  }

  const allFolderPaths: string[] = [];

  function finalize(folder: MutableFolder): FileTreeFolder {
    const childFolders = [...folder.folders.values()]
      .sort((a, b) => compareStrings(a.name, b.name))
      .map(finalize);
    const childFiles = [...folder.files].sort(
      (a, b) => compareStrings(a.name, b.name) || compareStrings(a.path, b.path),
    );
    const descendantIds = new Set<string>(childFiles.map((file) => file.key));
    for (const sub of childFolders) {
      for (const id of sub.descendantIds) descendantIds.add(id);
    }
    if (folder.path.length > 0) allFolderPaths.push(folder.path);
    return {
      name: folder.name,
      path: folder.path,
      folders: childFolders,
      files: childFiles,
      fileCount: descendantIds.size,
      descendantIds,
    };
  }

  const finalized = finalize(root);
  const rootLabel =
    finalized.folders.length === 1 && finalized.files.length === 0
      ? `${finalized.folders[0]?.name ?? repoName}/`
      : `${repoName}/`;

  return {
    root: finalized,
    rootLabel,
    totalFiles,
    allFolderPaths,
  };
}

/** Ancestor directory paths of `filePath` from shallowest to deepest. */
export function ancestorFolderPaths(filePath: string): readonly string[] {
  if (filePath.length === 0) return [];
  const parts = filePath.split('/').filter((segment) => segment.length > 0);
  const result: string[] = [];
  let acc = '';
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i] ?? '';
    acc = acc.length > 0 ? `${acc}/${seg}` : seg;
    result.push(acc);
  }
  return result;
}

export interface FilteredTreeFolder extends FileTreeFolder {
  readonly folders: readonly FilteredTreeFolder[];
  readonly visibleCount: number;
}

/** Filters the directory tree by text query and optional blast-radius membership. */
export function filterFileTree(
  folder: FileTreeFolder,
  options: {
    readonly query: string;
    readonly blastRadiusOnly?: boolean;
    readonly depths?: ReadonlyMap<string, number>;
  },
): FilteredTreeFolder | null {
  const needle = options.query.trim().toLowerCase();
  const blastOnly = options.blastRadiusOnly === true && options.depths !== undefined;

  const matchedFiles = folder.files.filter((file) => {
    if (blastOnly && !options.depths?.has(file.key)) return false;
    if (needle.length === 0) return true;
    return file.path.toLowerCase().includes(needle) || file.name.toLowerCase().includes(needle);
  });

  const matchedFolders: FilteredTreeFolder[] = [];
  for (const sub of folder.folders) {
    const filtered = filterFileTree(sub, options);
    if (filtered !== null) matchedFolders.push(filtered);
  }

  if (matchedFiles.length === 0 && matchedFolders.length === 0) return null;

  let visibleCount = matchedFiles.length;
  for (const sub of matchedFolders) visibleCount += sub.visibleCount;

  return {
    ...folder,
    folders: matchedFolders,
    files: matchedFiles,
    visibleCount,
  };
}

/** Flattens a filtered tree into display rows respecting `openFolders` (or force-open when filtering). */
export function flattenFileTree(
  root: FilteredTreeFolder | null,
  openFolders: ReadonlySet<string>,
  forceExpandAll = false,
): readonly FlatTreeRow[] {
  if (root === null) return [];
  const rows: FlatTreeRow[] = [];

  const visit = (folder: FilteredTreeFolder, depth: number): void => {
    for (const sub of folder.folders) {
      const isOpen = forceExpandAll || openFolders.has(sub.path);
      rows.push({
        kind: 'folder',
        key: `dir:${sub.path}`,
        depth,
        folder: sub,
        isOpen,
        visibleCount: sub.visibleCount,
      });
      if (isOpen) visit(sub, depth + 1);
    }
    for (const file of folder.files) {
      rows.push({
        kind: 'file',
        key: file.key,
        depth,
        file,
      });
    }
  };

  visit(root, 0);
  return rows;
}

/** Counts downstream affected files (excluding the selected origin) inside `folder`. */
export function countAffectedInFolder(
  folder: FileTreeFolder,
  depths: ReadonlyMap<string, number>,
  originId: string | null,
): number {
  let count = 0;
  for (const id of folder.descendantIds) {
    if (id !== originId && depths.has(id)) count += 1;
  }
  return count;
}

/** Helper to derive a readable display label for a community cluster from its file paths. */
export function communityAreaLabel(community: number, members: readonly StoredGraphNode[]): string {
  const segmentCounts = new Map<string, number>();
  for (const node of members) {
    const parts = node.attributes.path.split('/').filter((seg) => seg.length > 0);
    if (parts.length < 2) continue;
    // Prefer the second segment when files live under `src/` or `server/` so
    // areas read as `graph`, `answer`, `analysis` rather than all saying `src`.
    const candidate =
      (parts[0] === 'src' ||
        parts[0] === 'server' ||
        parts[0] === 'packages' ||
        parts[0] === 'apps') &&
      parts.length >= 3
        ? parts[1]
        : parts[0];
    if (candidate === undefined || candidate.length === 0) continue;
    segmentCounts.set(candidate, (segmentCounts.get(candidate) ?? 0) + 1);
  }

  let bestSegment: string | null = null;
  let bestCount = 0;
  for (const [segment, count] of segmentCounts) {
    if (
      count > bestCount ||
      (count === bestCount && bestSegment !== null && segment < bestSegment)
    ) {
      bestSegment = segment;
      bestCount = count;
    }
  }

  if (bestSegment !== null && bestCount >= Math.max(2, Math.ceil(members.length * 0.3))) {
    return `${bestSegment}`;
  }
  return `Community ${community}`;
}
