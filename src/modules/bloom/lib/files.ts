import type { StoredGraphNode } from '@/api/contracts';
import type { ParsedGraph } from '@/modules/graph';

/** One file of the `Repository`. Its position in `BloomFiles.files` is its id everywhere in Bloom. */
export interface BloomFile {
  readonly key: string;
  readonly path: string;
  readonly name: string;
  /** The name, with enough of its folders when other files have the same name. */
  readonly label: string;
  /** Lines recorded by the `Analysis`; absent when it did not measure the file. */
  readonly lines: number | undefined;
  readonly fileClass: string | undefined;
}

export interface Folder {
  readonly path: string;
  readonly folders: readonly Folder[];
  /** Files directly in this folder. */
  readonly own: readonly number[];
  /** Every file below this folder. */
  readonly all: readonly number[];
  /** Files below this folder that have an import in or out. */
  readonly petals: number;
}

export interface BloomFiles {
  readonly files: readonly BloomFile[];
  readonly byKey: ReadonlyMap<string, number>;
  readonly imports: readonly (readonly number[])[];
  readonly importedBy: readonly (readonly number[])[];
  readonly top: Folder;
}

/**
 * Go and Java import a whole directory. Those imports become links to the
 * source files directly in it. The cap keeps a repository with huge directories
 * imported from everywhere from multiplying into millions of links.
 */
const MAX_DIRECTORY_LINKS = 200_000;

const parentPath = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface OpenFolder {
  readonly path: string;
  readonly folders: OpenFolder[];
  readonly own: number[];
  all: number[];
  petals: number;
}

function buildFolders(paths: readonly string[], connected: (file: number) => boolean): Folder {
  const top: OpenFolder = { path: '', folders: [], own: [], all: [], petals: 0 };
  const known = new Map<string, OpenFolder>([['', top]]);
  const folderAt = (path: string): OpenFolder => {
    const existing = known.get(path);
    if (existing !== undefined) return existing;
    const folder: OpenFolder = { path, folders: [], own: [], all: [], petals: 0 };
    known.set(path, folder);
    folderAt(parentPath(path)).folders.push(folder);
    return folder;
  };
  paths.forEach((path, file) => {
    folderAt(parentPath(path)).own.push(file);
  });
  // Deepest first, so every folder is totalled after the folders inside it.
  const deepestFirst = [...known.values()].sort(
    (a, b) => b.path.split('/').length - a.path.split('/').length || byText(b.path, a.path),
  );
  for (const folder of deepestFirst) {
    if (folder === top) continue;
    totalFolder(folder, connected);
  }
  totalFolder(top, connected);
  return top;
}

function totalFolder(folder: OpenFolder, connected: (file: number) => boolean): void {
  folder.folders.sort((a, b) => byText(a.path, b.path));
  folder.all = [...folder.own, ...folder.folders.flatMap((child) => child.all)];
  folder.petals =
    folder.own.filter(connected).length +
    folder.folders.reduce((sum, child) => sum + child.petals, 0);
}

/**
 * The shortest ending of each path that no other file shares. A long one keeps
 * only the folder that tells it apart: `parser/…/lib.rs`.
 */
function labelsOf(paths: readonly string[], names: readonly string[]): string[] {
  const labels = [...names];
  const sameName = new Map<string, number[]>();
  names.forEach((name, index) => {
    const list = sameName.get(name);
    if (list === undefined) sameName.set(name, [index]);
    else list.push(index);
  });
  for (const [name, group] of sameName) {
    let clashing = group;
    for (let length = 2; clashing.length > 1; length += 1) {
      const bySuffix = new Map<string, number[]>();
      for (const index of clashing) {
        const suffix = (paths[index] ?? '').split('/').slice(-length).join('/');
        bySuffix.set(suffix, [...(bySuffix.get(suffix) ?? []), index]);
      }
      clashing = [];
      for (const [suffix, members] of bySuffix) {
        const [only] = members;
        if (members.length > 1) clashing.push(...members);
        else if (only !== undefined) {
          const segments = suffix.split('/');
          labels[only] = segments.length > 3 ? `${segments[0]}/…/${name}` : suffix;
        }
      }
    }
  }
  return labels;
}

/** Files with an import in or out are petals; the others are seeds. */
export const isConnected = (
  links: Pick<BloomFiles, 'imports' | 'importedBy'>,
  file: number,
): boolean => (links.imports[file]?.length ?? 0) + (links.importedBy[file]?.length ?? 0) > 0;

/** Reads the files, folders and file-to-file imports out of a stored `Graph`. */
export function readFiles(graph: ParsedGraph): BloomFiles {
  // Sorted by path, so the order of nodes in the snapshot never changes a garden.
  const nodes = graph.nodes
    .filter((node) => node.attributes.kind === 'file')
    .sort((a, b) => byText(a.attributes.path, b.attributes.path));
  const paths = nodes.map((node) => node.attributes.path);
  const names = paths.map((path) => path.slice(path.lastIndexOf('/') + 1));
  const labels = labelsOf(paths, names);
  const files = nodes.map(
    (node, index): BloomFile => ({
      key: node.key,
      path: node.attributes.path,
      name: names[index] ?? node.attributes.path,
      label: labels[index] ?? node.attributes.path,
      lines: node.attributes.metrics?.loc,
      fileClass: node.attributes.fileClass,
    }),
  );
  const byKey = new Map(files.map((file, index) => [file.key, index]));
  const links = readImports(graph, nodes, byKey);
  return { files, byKey, ...links, top: buildFolders(paths, (file) => isConnected(links, file)) };
}

function readImports(
  graph: ParsedGraph,
  nodes: readonly StoredGraphNode[],
  byKey: ReadonlyMap<string, number>,
): { imports: number[][]; importedBy: number[][] } {
  const directories = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.attributes.kind !== 'file') directories.set(node.key, node.attributes.path);
  }
  const sourcesIn = new Map<string, number[]>();
  nodes.forEach((node, index) => {
    if (node.attributes.fileClass !== 'source' && node.attributes.fileClass !== 'entry') return;
    const folder = parentPath(node.attributes.path);
    const list = sourcesIn.get(folder);
    if (list === undefined) sourcesIn.set(folder, [index]);
    else list.push(index);
  });

  const targets = nodes.map(() => new Set<number>());
  let directoryLinks = 0;
  for (const edge of graph.edges) {
    if (edge.attributes.type !== 'imports') continue;
    const from = byKey.get(edge.source);
    if (from === undefined) continue;
    const to = byKey.get(edge.target);
    if (to !== undefined) {
      if (to !== from) targets[from]?.add(to);
      continue;
    }
    const directory = directories.get(edge.target);
    if (directory === undefined) continue;
    for (const file of sourcesIn.get(directory) ?? []) {
      if (directoryLinks >= MAX_DIRECTORY_LINKS) break;
      if (file === from) continue;
      directoryLinks += 1;
      targets[from]?.add(file);
    }
  }
  const imports = targets.map((set) => [...set].sort((a, b) => a - b));
  const importedBy: number[][] = nodes.map(() => []);
  imports.forEach((list, from) => {
    for (const to of list) importedBy[to]?.push(from);
  });
  return { imports, importedBy };
}
