import type { GraphEdgeType, GraphFileClass, GraphNodeKind } from './types';

/**
 * The pure World projection: one stored `Graph` export becomes the picture
 * `Answers` are staged on. It reads only the graph and the stored diagnostics,
 * never the network, the database or a model.
 *
 * The level rule, in order: three or more `Package`s in distinct folders make a
 * package World (Islands are Packages, Bridges are `depends_on` edges);
 * otherwise Islands are top-level folders, stepping into a folder that holds
 * more than 80% of the files, then deeper past four levels while fewer than
 * three Islands remain, then file kinds. At most twelve Islands are drawn.
 */

/** At most this many Islands are drawn; the rest merge into `everything else`. */
export const WORLD_MAX_ISLANDS = 12;
/** How many of an Island's largest sub-folders the projection carries. */
export const WORLD_SUBFOLDER_LIMIT = 3;
/** How deep the 80% step-in rule goes before the too-few rule takes over. */
const WORLD_STEP_DEPTH = 4;
/** The merged Island holds every candidate past the cap. */
const OVERFLOW_ID = 'other';

export type WorldLevel = 'packages' | 'folders';

export type WorldIslandKind = 'package' | 'folder' | 'root' | 'kind' | 'other';

export interface WorldSubfolder {
  readonly path: string;
  readonly label: string;
  readonly files: number;
}

export interface WorldIsland {
  /** Stable identity derived from the graph; positions are never stored. */
  readonly key: string;
  readonly label: string;
  readonly kind: WorldIslandKind;
  /** The directory the Island covers; empty for the repository root and file kinds. */
  readonly path: string;
  readonly files: number;
  /** Its largest direct sub-folders, by file count. */
  readonly subfolders: readonly WorldSubfolder[];
}

export interface WorldBridge {
  readonly from: string;
  readonly to: string;
  /** Package worlds have one bridge per dependency; folder worlds count imports. */
  readonly weight: number;
}

export interface WorldDiagnosticCount {
  readonly island: string;
  readonly count: number;
}

export interface WorldProjection {
  readonly level: WorldLevel;
  readonly islands: readonly WorldIsland[];
  readonly bridges: readonly WorldBridge[];
  readonly diagnosticsByIsland: readonly WorldDiagnosticCount[];
  /** True when the Island cap merged parts of the repository into `everything else`. */
  readonly truncated: boolean;
}

/** One node of a serialized graphology export. */
export interface WorldGraphNode {
  readonly key: string;
  /** Graphology's export types this optional; every node the builder writes has one. */
  readonly attributes?: {
    readonly kind: GraphNodeKind;
    readonly path: string;
    readonly label: string;
    readonly fileClass?: GraphFileClass;
  };
}

/** One edge of a serialized graphology export. */
export interface WorldGraphEdge {
  readonly key: string;
  readonly source: string;
  readonly target: string;
  /** Graphology's export types this optional; every edge the builder writes has one. */
  readonly attributes?: {
    readonly type: GraphEdgeType;
    readonly weight?: number;
  };
}

export interface WorldGraphExport {
  readonly nodes: readonly WorldGraphNode[];
  readonly edges: readonly WorldGraphEdge[];
}

export interface WorldDiagnosticInput {
  readonly path: string | null;
  readonly code: string;
}

export interface WorldProjectInput {
  readonly graph: WorldGraphExport;
  readonly diagnostics?: readonly WorldDiagnosticInput[];
}

interface Candidate extends Omit<WorldIsland, 'subfolders'> {
  /** Stable id used to remap files, Bridges and diagnostics before the cap. */
  readonly id: string;
  subfolders: WorldSubfolder[];
}

interface RepositoryFile {
  readonly path: string;
  readonly fileClass: GraphFileClass;
}

export function projectWorld(input: WorldProjectInput): WorldProjection {
  const { nodes, edges } = input.graph;
  const repoNode = nodes.find((node) => node.attributes?.kind === 'repo');

  if (repoNode === undefined) {
    return {
      level: 'packages',
      islands: [],
      bridges: [],
      diagnosticsByIsland: [],
      truncated: false,
    };
  }

  const files = collectFiles(nodes);
  const packageFolders = new Set<string>();
  for (const node of nodes) {
    if (node.attributes?.kind !== 'package') continue;
    if (node.attributes.path === '') continue;
    packageFolders.add(node.attributes.path);
  }

  // A package World is the monorepo reading; a repository that cannot fill it
  // with at least three Islands still gets a readable folder World.
  if (packageFolders.size >= 3) {
    const packages = projectPackageWorld({
      nodes,
      edges,
      repoNode,
      diagnostics: input.diagnostics ?? [],
    });
    if (packages.islands.length >= 3 || files.length < 3) return packages;
  }

  return projectFolderWorld({
    nodes,
    edges,
    repoNode,
    files,
    diagnostics: input.diagnostics ?? [],
  });
}

function collectFiles(nodes: readonly WorldGraphNode[]): RepositoryFile[] {
  const files: RepositoryFile[] = [];
  for (const node of nodes) {
    if (node.attributes?.kind !== 'file') continue;
    files.push({ path: node.attributes.path, fileClass: node.attributes.fileClass ?? 'other' });
  }
  return files;
}

function projectPackageWorld(input: {
  readonly nodes: readonly WorldGraphNode[];
  readonly edges: readonly WorldGraphEdge[];
  readonly repoNode: WorldGraphNode;
  readonly diagnostics: readonly WorldDiagnosticInput[];
}): WorldProjection {
  const { nodes, edges, repoNode } = input;
  const nodeByKey = new Map(nodes.map((node) => [node.key, node]));
  const children = directChildren(edges);
  const parent = new Map<string, string>();
  for (const edge of edges) {
    if (edge.attributes?.type !== 'contains') continue;
    parent.set(edge.target, edge.source);
  }

  // Every file belongs to the deepest Package that contains it, else the root.
  const filesByIsland = new Map<string, number>();
  const assignedTo = new Map<string, string>();
  let rootFiles = 0;
  for (const node of nodes) {
    if (node.attributes?.kind !== 'file') continue;
    let islandKey = repoNode.key;
    let cursor = parent.get(node.key);
    while (cursor !== undefined) {
      if (nodeByKey.get(cursor)?.attributes?.kind === 'package') {
        islandKey = cursor;
        break;
      }
      cursor = parent.get(cursor);
    }
    assignedTo.set(node.key, islandKey);
    if (islandKey === repoNode.key) {
      rootFiles += 1;
      continue;
    }
    filesByIsland.set(islandKey, (filesByIsland.get(islandKey) ?? 0) + 1);
  }

  const assignedCache = new Map<string, number>();
  function assignedCount(islandNode: string, key: string): number {
    const cacheKey = `${islandNode}\u0000${key}`;
    const cached = assignedCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const node = nodeByKey.get(key);
    if (node === undefined) return 0;
    let total = node.attributes?.kind === 'file' && assignedTo.get(key) === islandNode ? 1 : 0;
    for (const child of children.get(key) ?? []) total += assignedCount(islandNode, child);
    assignedCache.set(cacheKey, total);
    return total;
  }

  const candidates: Candidate[] = [];
  for (const node of nodes) {
    const attributes = node.attributes;
    if (attributes?.kind !== 'package') continue;
    const files = filesByIsland.get(node.key) ?? 0;
    // A Package whose files all belong to nested Packages is not its own Island.
    if (files === 0) continue;
    candidates.push({
      id: node.key,
      key: node.key,
      label: attributes.label.length > 0 ? attributes.label : basename(attributes.path),
      kind: 'package',
      path: attributes.path,
      files,
      subfolders: subfolders(node.key, children, nodeByKey, assignedCount),
    });
  }

  if (rootFiles > 0) {
    candidates.push({
      id: repoNode.key,
      key: repoNode.key,
      label: 'repository root',
      kind: 'root',
      path: '',
      files: rootFiles,
      subfolders: subfolders(repoNode.key, children, nodeByKey, assignedCount),
    });
  }

  candidates.sort(compareCandidates);
  const { islands, overflow } = capIslands(candidates);
  const remap = remapById(islands, overflow);
  const resolve = (path: string | null): string | undefined => islandForPath(path, candidates)?.id;

  return {
    level: 'packages',
    islands: islands.map(toIsland),
    bridges: projectPackageBridges(edges, remap),
    diagnosticsByIsland: projectDiagnostics(input.diagnostics, resolve, remap),
    truncated: overflow.size > 0,
  };
}

function projectFolderWorld(input: {
  readonly nodes: readonly WorldGraphNode[];
  readonly edges: readonly WorldGraphEdge[];
  readonly repoNode: WorldGraphNode;
  readonly files: readonly RepositoryFile[];
  readonly diagnostics: readonly WorldDiagnosticInput[];
}): WorldProjection {
  const { files } = input;
  if (files.length === 0) {
    return {
      level: 'folders',
      islands: [],
      bridges: [],
      diagnosticsByIsland: [],
      truncated: false,
    };
  }

  const indexed = indexFolders(files);
  const frontier = folderFrontier(indexed.folders, indexed.rootFiles, files.length);
  const folderIslands =
    frontier.subtree.size + frontier.direct.size + (indexed.rootFiles > 0 ? 1 : 0);

  const kinds = folderIslands < 3 ? fileKindWorld(files) : undefined;
  const drafts: Candidate[] =
    kinds?.drafts ??
    folderDrafts({
      folders: indexed.folders,
      subtree: frontier.subtree,
      direct: frontier.direct,
      rootFiles: indexed.rootFiles,
      repoKey: input.repoNode.key,
    });

  const assignedId = new Map<string, string>();
  let locate: ((path: string) => string | undefined) | undefined;
  if (kinds !== undefined) {
    for (const [path, id] of kinds.assignedId) assignedId.set(path, id);
  } else {
    locate = folderLocator(drafts);
    const byIsland = new Map<string, RepositoryFile[]>();
    for (const file of files) {
      const id = locate(file.path);
      if (id === undefined) continue;
      assignedId.set(file.path, id);
      const list = byIsland.get(id);
      if (list === undefined) byIsland.set(id, [file]);
      else list.push(file);
    }
    for (const draft of drafts) {
      if (draft.kind !== 'folder' && draft.kind !== 'root') continue;
      draft.subfolders = subfoldersOf(draft, byIsland.get(draft.id) ?? []);
    }
  }

  drafts.sort(compareCandidates);
  const { islands, overflow } = capIslands(drafts);
  const remap = remapById(islands, overflow);

  const idForPath = (path: string): string | undefined => assignedId.get(path) ?? locate?.(path);
  const resolve = (path: string | null): string | undefined =>
    path === null ? locate?.('') : idForPath(path);

  return {
    level: 'folders',
    islands: islands.map(toIsland),
    bridges: projectFolderBridges(input.edges, input.nodes, remap, idForPath),
    diagnosticsByIsland: projectDiagnostics(input.diagnostics, resolve, remap),
    truncated: overflow.size > 0,
  };
}

function directChildren(edges: readonly WorldGraphEdge[]): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.attributes?.type !== 'contains') continue;
    const list = children.get(edge.source);
    if (list === undefined) children.set(edge.source, [edge.target]);
    else list.push(edge.target);
  }
  return children;
}

function basename(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

function compareCandidates(left: Candidate, right: Candidate): number {
  if (left.files !== right.files) return right.files - left.files;
  if (left.path !== right.path) return left.path < right.path ? -1 : 1;
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

/** Direct child folders with their recursive file counts, largest first. */
function subfolders(
  islandNode: string,
  children: ReadonlyMap<string, readonly string[]>,
  nodeByKey: ReadonlyMap<string, WorldGraphNode>,
  assignedCount: (islandNode: string, key: string) => number,
): WorldSubfolder[] {
  const folders: WorldSubfolder[] = [];
  for (const child of children.get(islandNode) ?? []) {
    const node = nodeByKey.get(child);
    const attributes = node?.attributes;
    if (attributes === undefined || attributes.kind !== 'folder') continue;
    const files = assignedCount(islandNode, child);
    if (files === 0) continue;
    folders.push({
      path: attributes.path,
      label: attributes.label.length > 0 ? attributes.label : basename(attributes.path),
      files,
    });
  }
  folders.sort((left, right) => right.files - left.files || left.path.localeCompare(right.path));
  return folders.slice(0, WORLD_SUBFOLDER_LIMIT);
}

interface CappedIslands {
  readonly islands: readonly Candidate[];
  /** Candidate ids merged into the single `everything else` Island. */
  readonly overflow: ReadonlySet<string>;
}

function capIslands(sorted: readonly Candidate[]): CappedIslands {
  if (sorted.length <= WORLD_MAX_ISLANDS) return { islands: sorted, overflow: new Set() };

  // Keep room for the merged Island, so the World never exceeds the cap.
  const kept = sorted.slice(0, WORLD_MAX_ISLANDS - 1);
  const rest = sorted.slice(WORLD_MAX_ISLANDS - 1);
  const overflow = new Set(rest.map((island) => island.id));
  const files = rest.reduce((total, island) => total + island.files, 0);
  const merged: Candidate = {
    id: OVERFLOW_ID,
    key: OVERFLOW_ID,
    label: 'everything else',
    kind: 'other',
    path: '',
    files,
    subfolders: [],
  };
  return { islands: [...kept, merged], overflow };
}

function remapById(
  islands: readonly Candidate[],
  overflow: ReadonlySet<string>,
): (id: string) => string | undefined {
  const keyById = new Map(islands.map((island) => [island.id, island.key]));
  return (id) => keyById.get(id) ?? (overflow.has(id) ? OVERFLOW_ID : undefined);
}

function toIsland(island: Candidate): WorldIsland {
  return {
    key: island.key,
    label: island.label,
    kind: island.kind,
    path: island.path,
    files: island.files,
    subfolders: island.subfolders,
  };
}

/**
 * A package World's Bridges: one per Package pair, so a dependency declared
 * twice (dev and peer) still counts once, and the heavier duplicate wins after
 * the cap merges Islands.
 */
function projectPackageBridges(
  edges: readonly WorldGraphEdge[],
  remap: (id: string) => string | undefined,
): WorldBridge[] {
  const bridges = new Map<string, WorldBridge>();
  for (const edge of edges) {
    if (edge.attributes?.type !== 'depends_on') continue;
    const from = remap(edge.source);
    const to = remap(edge.target);
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${from}\u0000${to}`;
    const existing = bridges.get(key);
    const weight = edge.attributes.weight ?? 1;
    if (existing === undefined) bridges.set(key, { from, to, weight });
    else if (weight > existing.weight) bridges.set(key, { from, to, weight });
  }
  return sortBridges(bridges);
}

/**
 * A folder World's Bridges: one per pair of files that import across Islands,
 * so the weight is how many such imports exist. A dependency edge is not a
 * folder import and is ignored.
 */
function projectFolderBridges(
  edges: readonly WorldGraphEdge[],
  nodes: readonly WorldGraphNode[],
  remap: (id: string) => string | undefined,
  idForPath: (path: string) => string | undefined,
): WorldBridge[] {
  const nodeByKey = new Map(nodes.map((node) => [node.key, node]));
  const bridges = new Map<string, WorldBridge>();
  for (const edge of edges) {
    if (edge.attributes?.type !== 'imports') continue;
    const source = nodeByKey.get(edge.source);
    const target = nodeByKey.get(edge.target);
    if (source?.attributes === undefined || target?.attributes === undefined) continue;
    const sourceId = idForPath(source.attributes.path);
    const targetId = idForPath(target.attributes.path);
    if (sourceId === undefined || targetId === undefined) continue;
    const from = remap(sourceId);
    const to = remap(targetId);
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${from}\u0000${to}`;
    const existing = bridges.get(key);
    if (existing === undefined) bridges.set(key, { from, to, weight: 1 });
    else bridges.set(key, { from, to, weight: existing.weight + 1 });
  }
  return sortBridges(bridges);
}

function sortBridges(bridges: ReadonlyMap<string, WorldBridge>): WorldBridge[] {
  return [...bridges.values()].sort((left, right) =>
    left.from !== right.from
      ? left.from < right.from
        ? -1
        : 1
      : left.to < right.to
        ? -1
        : left.to > right.to
          ? 1
          : 0,
  );
}

function projectDiagnostics(
  diagnostics: readonly WorldDiagnosticInput[],
  resolve: (path: string | null) => string | undefined,
  remap: (id: string) => string | undefined,
): WorldDiagnosticCount[] {
  const counts = new Map<string, number>();
  for (const diagnostic of diagnostics) {
    const id = resolve(diagnostic.path);
    if (id === undefined) continue;
    const key = remap(id);
    if (key === undefined) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([island, count]) => ({ island, count }))
    .sort((left, right) => (left.island < right.island ? -1 : left.island > right.island ? 1 : 0));
}

/** The deepest package Island whose path contains the diagnostic's file, else the root. */
function islandForPath(
  path: string | null,
  candidates: readonly Candidate[],
): Candidate | undefined {
  const root = candidates.find((island) => island.kind === 'root');
  if (path === null) return root;
  let best: Candidate | undefined;
  for (const island of candidates) {
    if (island.kind !== 'package' && island.kind !== 'folder') continue;
    if (path !== island.path && !path.startsWith(`${island.path}/`)) continue;
    if (best === undefined || island.path.length > best.path.length) best = island;
  }
  return best ?? root;
}

interface FolderStats {
  readonly path: string;
  readonly depth: number;
  /** Files directly inside the folder. */
  direct: number;
  /** Files anywhere under the folder. */
  total: number;
  readonly children: Set<string>;
}

/** Count file paths into a folder tree; the root folder has the empty path. */
function indexFolders(files: readonly RepositoryFile[]): {
  folders: Map<string, FolderStats>;
  rootFiles: number;
} {
  const folders = new Map<string, FolderStats>();
  const folder = (path: string): FolderStats => {
    const existing = folders.get(path);
    if (existing !== undefined) return existing;
    const created: FolderStats = {
      path,
      depth: path === '' ? 0 : path.split('/').length,
      direct: 0,
      total: 0,
      children: new Set(),
    };
    folders.set(path, created);
    return created;
  };
  folder('');
  let rootFiles = 0;

  for (const file of files) {
    const index = file.path.lastIndexOf('/');
    if (index === -1) {
      rootFiles += 1;
      folder('').direct += 1;
      continue;
    }
    const directory = file.path.slice(0, index);
    folder(directory).direct += 1;
    let current = '';
    for (const segment of directory.split('/')) {
      const parent = current;
      current = current === '' ? segment : `${current}/${segment}`;
      folder(parent).children.add(current);
      folder(current).total += 1;
    }
  }

  return { folders, rootFiles };
}

interface FolderFrontier {
  /** Folders that stand for their whole subtree. */
  readonly subtree: ReadonlySet<string>;
  /** Folders stepped into that keep only their direct files. */
  readonly direct: ReadonlySet<string>;
}

/**
 * Rule 3 steps into a folder holding more than 80% of the files, up to four
 * levels. Rule 4 keeps stepping deeper while the World would show fewer than
 * three Islands; the file-kind fallback takes over after that.
 */
function folderFrontier(
  folders: ReadonlyMap<string, FolderStats>,
  rootFiles: number,
  totalFiles: number,
): FolderFrontier {
  const subtree = new Set<string>();
  for (const child of folders.get('')?.children ?? []) {
    if ((folders.get(child)?.total ?? 0) > 0) subtree.add(child);
  }
  const direct = new Set<string>();

  const expand = (path: string): void => {
    const node = folders.get(path);
    if (node === undefined) return;
    subtree.delete(path);
    if (node.direct > 0) direct.add(path);
    for (const child of node.children) {
      if ((folders.get(child)?.total ?? 0) > 0) subtree.add(child);
    }
  };

  const dominant = (): string | undefined => {
    let best: FolderStats | undefined;
    for (const path of subtree) {
      const node = folders.get(path);
      if (node === undefined || node.children.size === 0) continue;
      if (node.depth >= WORLD_STEP_DEPTH) continue;
      if (node.total * 5 <= totalFiles * 4) continue;
      if (
        best === undefined ||
        node.total > best.total ||
        (node.total === best.total && node.path < best.path)
      ) {
        best = node;
      }
    }
    return best?.path;
  };

  for (let path = dominant(); path !== undefined; path = dominant()) expand(path);

  const islandCount = (): number => subtree.size + direct.size + (rootFiles > 0 ? 1 : 0);
  while (islandCount() < 3) {
    let largest: FolderStats | undefined;
    for (const path of subtree) {
      const node = folders.get(path);
      if (node === undefined || node.children.size === 0) continue;
      if (
        largest === undefined ||
        node.total > largest.total ||
        (node.total === largest.total && node.path < largest.path)
      ) {
        largest = node;
      }
    }
    if (largest === undefined) break;
    expand(largest.path);
  }

  return { subtree, direct };
}

function folderDrafts(input: {
  readonly folders: ReadonlyMap<string, FolderStats>;
  readonly subtree: ReadonlySet<string>;
  readonly direct: ReadonlySet<string>;
  readonly rootFiles: number;
  readonly repoKey: string;
}): Candidate[] {
  const drafts: Candidate[] = [];
  for (const path of input.subtree) {
    const node = input.folders.get(path);
    if (node === undefined) continue;
    drafts.push(folderDraft(path, node.total));
  }
  for (const path of input.direct) {
    const node = input.folders.get(path);
    if (node === undefined) continue;
    drafts.push(folderDraft(path, node.direct));
  }
  if (input.rootFiles > 0) {
    drafts.push({
      id: input.repoKey,
      key: input.repoKey,
      label: 'repository root',
      kind: 'root',
      path: '',
      files: input.rootFiles,
      subfolders: [],
    });
  }
  return drafts;

  function folderDraft(path: string, files: number): Candidate {
    return {
      id: `folder:${path}`,
      key: `folder:${path}`,
      label: basename(path),
      kind: 'folder',
      path,
      files,
      subfolders: [],
    };
  }
}

/**
 * The deepest folder Island covering a path, falling back to the repository
 * root. Walks the path's ancestors, so assignment stays linear in file count
 * even when the graph has many candidate folders.
 */
function folderLocator(drafts: readonly Candidate[]): (path: string) => string | undefined {
  const idByPath = new Map<string, string>();
  for (const draft of drafts) {
    if (draft.kind === 'folder') idByPath.set(draft.path, draft.id);
  }
  const root = drafts.find((draft) => draft.kind === 'root')?.id;

  return (path) => {
    let current = path;
    for (;;) {
      const id = idByPath.get(current);
      if (id !== undefined) return id;
      const index = current.lastIndexOf('/');
      if (index === -1) return root;
      current = current.slice(0, index);
    }
  };
}

/** The direct sub-folders of one folder Island that hold its files, largest first. */
function subfoldersOf(island: Candidate, islandFiles: readonly RepositoryFile[]): WorldSubfolder[] {
  if (island.kind !== 'folder') return [];
  const counts = new Map<string, number>();
  for (const file of islandFiles) {
    const relative = island.path === '' ? file.path : file.path.slice(island.path.length + 1);
    const index = relative.indexOf('/');
    if (index === -1) continue;
    const path =
      island.path === '' ? relative.slice(0, index) : `${island.path}/${relative.slice(0, index)}`;
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([path, files]) => ({ path, label: basename(path), files }))
    .sort((left, right) => right.files - left.files || left.path.localeCompare(right.path))
    .slice(0, WORLD_SUBFOLDER_LIMIT);
}

const FILE_KINDS = ['source', 'tests', 'docs', 'config', 'assets', 'other'] as const;
type FileKind = (typeof FILE_KINDS)[number];

/** Entry points read as source; every graph file class maps to one kind Island. */
function fileKind(fileClass: GraphFileClass): FileKind {
  switch (fileClass) {
    case 'entry':
    case 'source':
      return 'source';
    case 'test':
      return 'tests';
    case 'doc':
      return 'docs';
    case 'config':
      return 'config';
    case 'asset':
      return 'assets';
    default:
      return 'other';
  }
}

/**
 * The fallback when folders cannot give three Islands: kinds of file, then (if
 * even that cannot) one Island per file, so the World never shows one lonely
 * Island. A repository with fewer than three files keeps its natural shape.
 */
function fileKindWorld(files: readonly RepositoryFile[]): {
  readonly drafts: Candidate[];
  readonly assignedId: ReadonlyMap<string, string>;
} {
  const groups = new Map<FileKind, RepositoryFile[]>();
  for (const file of files) {
    const kind = fileKind(file.fileClass);
    const group = groups.get(kind);
    if (group === undefined) groups.set(kind, [file]);
    else group.push(file);
  }

  if (groups.size >= 3 || files.length < 3) {
    const assignedId = new Map<string, string>();
    for (const file of files) assignedId.set(file.path, `kind:${fileKind(file.fileClass)}`);
    return {
      drafts: [...groups.entries()].map(([kind, members]) => ({
        id: `kind:${kind}`,
        key: `kind:${kind}`,
        label: kind,
        kind: 'kind',
        path: '',
        files: members.length,
        subfolders: [],
      })),
      assignedId,
    };
  }

  const assignedId = new Map<string, string>();
  for (const file of files) assignedId.set(file.path, `file:${file.path}`);
  return {
    drafts: files.map((file) => ({
      id: `file:${file.path}`,
      key: `file:${file.path}`,
      label: basename(file.path),
      kind: 'kind',
      path: file.path,
      files: 1,
      subfolders: [],
    })),
    assignedId,
  };
}
