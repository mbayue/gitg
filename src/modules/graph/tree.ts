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

  const order: MutableFolder[] = [];
  const stack: MutableFolder[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    order.push(current);
    for (const sub of current.folders.values()) {
      stack.push(sub);
    }
  }

  const built = new Map<MutableFolder, FileTreeFolder>();
  const allFolderPaths: string[] = [];
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const folder = order[i];
    if (folder === undefined) continue;
    const childFolders = [...folder.folders.values()]
      .sort((a, b) => compareStrings(a.name, b.name))
      .map((sub) => built.get(sub))
      .filter((sub): sub is FileTreeFolder => sub !== undefined);
    const childFiles = [...folder.files].sort(
      (a, b) => compareStrings(a.name, b.name) || compareStrings(a.path, b.path),
    );
    let fileCount = childFiles.length;
    for (const sub of childFolders) fileCount += sub.fileCount;
    if (folder.path.length > 0) allFolderPaths.push(folder.path);
    built.set(folder, {
      name: folder.name,
      path: folder.path,
      folders: childFolders,
      files: childFiles,
      fileCount,
    });
  }

  const finalized = built.get(root) ?? {
    name: root.name,
    path: root.path,
    folders: [],
    files: [],
    fileCount: 0,
  };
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

/** Filters the directory tree by text query. */
export function filterFileTree(
  folder: FileTreeFolder,
  options: { readonly query: string },
): FilteredTreeFolder | null {
  const needle = options.query.trim().toLowerCase();

  const order: FileTreeFolder[] = [];
  const stack: FileTreeFolder[] = [folder];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    order.push(current);
    for (const sub of current.folders) {
      stack.push(sub);
    }
  }

  const filteredByNode = new Map<FileTreeFolder, FilteredTreeFolder>();
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const current = order[i];
    if (current === undefined) continue;

    const matchedFiles = current.files.filter((file) => {
      if (needle.length === 0) return true;
      return file.path.toLowerCase().includes(needle) || file.name.toLowerCase().includes(needle);
    });

    const matchedFolders: FilteredTreeFolder[] = [];
    let visibleCount = matchedFiles.length;
    for (const sub of current.folders) {
      const subFiltered = filteredByNode.get(sub);
      if (subFiltered !== undefined) {
        matchedFolders.push(subFiltered);
        visibleCount += subFiltered.visibleCount;
      }
    }

    if (matchedFiles.length === 0 && matchedFolders.length === 0) continue;

    filteredByNode.set(current, {
      ...current,
      folders: matchedFolders,
      files: matchedFiles,
      visibleCount,
    });
  }

  return filteredByNode.get(folder) ?? null;
}

type FlattenStackEntry =
  | { readonly kind: 'folder'; readonly folder: FilteredTreeFolder; readonly depth: number }
  | { readonly kind: 'files'; readonly files: readonly FileTreeFile[]; readonly depth: number };

/** Flattens a filtered tree into display rows respecting `openFolders` (or force-open when filtering). */
export function flattenFileTree(
  root: FilteredTreeFolder | null,
  openFolders: ReadonlySet<string>,
  forceExpandAll = false,
): readonly FlatTreeRow[] {
  if (root === null) return [];
  const rows: FlatTreeRow[] = [];
  const stack: FlattenStackEntry[] = [];
  if (root.files.length > 0) {
    stack.push({ kind: 'files', files: root.files, depth: 0 });
  }
  for (let i = root.folders.length - 1; i >= 0; i -= 1) {
    const sub = root.folders[i];
    if (sub !== undefined) stack.push({ kind: 'folder', folder: sub, depth: 0 });
  }

  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    if (entry.kind === 'files') {
      for (const file of entry.files) {
        rows.push({
          kind: 'file',
          key: file.key,
          depth: entry.depth,
          file,
        });
      }
      continue;
    }

    const { folder, depth } = entry;
    const isOpen = forceExpandAll || openFolders.has(folder.path);
    rows.push({
      kind: 'folder',
      key: `dir:${folder.path}`,
      depth,
      folder,
      isOpen,
      visibleCount: folder.visibleCount,
    });
    if (isOpen) {
      if (folder.files.length > 0) {
        stack.push({ kind: 'files', files: folder.files, depth: depth + 1 });
      }
      for (let i = folder.folders.length - 1; i >= 0; i -= 1) {
        const sub = folder.folders[i];
        if (sub !== undefined) stack.push({ kind: 'folder', folder: sub, depth: depth + 1 });
      }
    }
  }

  return rows;
}
