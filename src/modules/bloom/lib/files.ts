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

export interface FolderSummary {
  readonly path: string;
  readonly name: string;
  readonly files: number;
}

export interface BloomFiles {
  readonly files: readonly BloomFile[];
  readonly byKey: ReadonlyMap<string, number>;
  readonly imports: readonly (readonly number[])[];
  readonly importedBy: readonly (readonly number[])[];
  readonly top: Folder;
  readonly folders: readonly FolderSummary[];
}

/**
 * Go and Java import a whole directory. Those imports become links to the
 * source files directly in it. The cap keeps a repository with huge directories
 * imported from everywhere from multiplying into millions of links.
 */
const MAX_DIRECTORY_LINKS = 200_000;

const parentPath = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
 * only the folder that tells it apart (`parser/…/lib.rs`) unless shortening
 * would clash with another file's label.
 */
function labelsOf(paths: readonly string[], names: readonly string[]): string[] {
  const labels = [...names];
  const segmentsOf = paths.map((path) => path.split('/'));
  const sameName = new Map<string, number[]>();
  names.forEach((name, index) => {
    const list = sameName.get(name);
    if (list === undefined) sameName.set(name, [index]);
    else list.push(index);
  });
  for (const [name, group] of sameName) {
    if (group.length < 2) continue;
    let clashing = group;
    const maxDepth = group.reduce(
      (deepest, index) => Math.max(deepest, segmentsOf[index]?.length ?? 1),
      1,
    );
    const resolved: { index: number; suffix: string; short: string | null }[] = [];
    for (let length = 2; clashing.length > 1 && length <= maxDepth; length += 1) {
      const bySuffix = new Map<string, number[]>();
      for (const index of clashing) {
        const suffix = (segmentsOf[index] ?? []).slice(-length).join('/');
        const bucket = bySuffix.get(suffix);
        if (bucket === undefined) bySuffix.set(suffix, [index]);
        else bucket.push(index);
      }
      clashing = [];
      for (const [suffix, members] of bySuffix) {
        const [only] = members;
        if (members.length > 1) {
          clashing.push(...members);
        } else if (only !== undefined) {
          const segments = suffix.split('/');
          resolved.push({
            index: only,
            suffix,
            short: segments.length > 3 ? `${segments[0]}/…/${name}` : null,
          });
        }
      }
    }
    for (const index of clashing) {
      labels[index] = paths[index] ?? name;
    }
    const shortCounts = new Map<string, number>();
    for (const item of resolved) {
      if (item.short !== null) shortCounts.set(item.short, (shortCounts.get(item.short) ?? 0) + 1);
    }
    for (const item of resolved) {
      labels[item.index] =
        item.short !== null && shortCounts.get(item.short) === 1 ? item.short : item.suffix;
    }
  }
  return labels;
}

/** Files with an import in or out are petals; the others are seeds. */
export const isConnected = (
  links: Pick<BloomFiles, 'imports' | 'importedBy'>,
  file: number,
): boolean => (links.imports[file]?.length ?? 0) + (links.importedBy[file]?.length ?? 0) > 0;

function flattenFolders(top: Folder): FolderSummary[] {
  const out: FolderSummary[] = [];
  const stack: Folder[] = [...top.folders];
  while (stack.length > 0) {
    const folder = stack.pop();
    if (folder === undefined) continue;
    out.push({
      path: folder.path,
      name: folder.path.slice(folder.path.lastIndexOf('/') + 1),
      files: folder.all.length,
    });
    for (const child of folder.folders) stack.push(child);
  }
  return out;
}

/** Reads the files, folders and file-to-file imports out of a stored `Graph`. */
export function readFiles(graph: ParsedGraph): BloomFiles {
  // Sorted by path (and key tie-breaker), so snapshot order never changes a garden.
  const nodes = graph.nodes
    .filter((node) => node.attributes.kind === 'file')
    .sort((a, b) => byText(a.attributes.path, b.attributes.path) || byText(a.key, b.key));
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
  const top = buildFolders(paths, (file) => isConnected(links, file));
  return { files, byKey, ...links, top, folders: flattenFolders(top) };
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
  const directoryEdges: [number, string][] = [];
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
    if (directory !== undefined) directoryEdges.push([from, directory]);
  }
  // Sort directory imports so hitting MAX_DIRECTORY_LINKS is independent of snapshot edge order.
  directoryEdges.sort((a, b) => a[0] - b[0] || byText(a[1], b[1]));
  let directoryLinks = 0;
  for (const [from, directory] of directoryEdges) {
    if (directoryLinks >= MAX_DIRECTORY_LINKS) break;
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
