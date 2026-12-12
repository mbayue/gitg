import type { GraphEdgeType, GraphNodeKind } from './types';

/**
 * The pure World projection: one stored `Graph` export becomes the picture
 * `Answers` are staged on. It reads only the graph and the stored diagnostics,
 * never the network, the database or a model.
 *
 * This ticket projects at package level only: Islands are `Package`s, Bridges
 * are `depends_on` edges between them, and files outside every Package form the
 * `repository root` Island. Ticket #61 adds the folder rule and fallbacks inside
 * this module; its callers keep using {@link projectWorld} unchanged.
 */

/** At most this many Islands are drawn; the rest merge into `everything else`. */
export const WORLD_MAX_ISLANDS = 12;
/** How many of an Island's largest sub-folders the projection carries. */
export const WORLD_SUBFOLDER_LIMIT = 3;

export type WorldLevel = 'packages' | 'folders';

export type WorldIslandKind = 'package' | 'folder' | 'root' | 'other';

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
  /** The directory the Island covers; empty for the repository root. */
  readonly path: string;
  readonly files: number;
  /** Its largest direct sub-folders, by file count. */
  readonly subfolders: readonly WorldSubfolder[];
}

export interface WorldBridge {
  readonly from: string;
  readonly to: string;
  /** Package worlds have one bridge per dependency; folder worlds weight by imports. */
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

interface Candidate extends WorldIsland {
  /** The graph node key the Island projects, used to remap bridges. */
  readonly node: string;
}

export function projectWorld(input: WorldProjectInput): WorldProjection {
  const { nodes, edges } = input.graph;
  const nodeByKey = new Map(nodes.map((node) => [node.key, node]));
  const children = new Map<string, string[]>();
  const parent = new Map<string, string>();
  for (const edge of edges) {
    if (edge.attributes?.type !== 'contains') continue;
    const list = children.get(edge.source);
    if (list === undefined) children.set(edge.source, [edge.target]);
    else list.push(edge.target);
    parent.set(edge.target, edge.source);
  }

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
      node: node.key,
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
      node: repoNode.key,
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
  const keyFor = new Map<string, string>(islands.map((island) => [island.node, island.key]));
  const remap = (key: string): string | undefined => {
    const direct = keyFor.get(key);
    if (direct !== undefined) return direct;
    return overflow.has(key) ? 'other' : undefined;
  };

  const bridges = projectBridges(edges, remap);
  const diagnosticsByIsland = projectDiagnostics(input.diagnostics ?? [], candidates, remap);

  return {
    level: 'packages',
    islands: islands.map(toIsland),
    bridges,
    diagnosticsByIsland,
    truncated: overflow.size > 0,
  };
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
  /** Node keys merged into the single `everything else` Island. */
  readonly overflow: ReadonlySet<string>;
}

function capIslands(sorted: readonly Candidate[]): CappedIslands {
  if (sorted.length <= WORLD_MAX_ISLANDS) return { islands: sorted, overflow: new Set() };

  // Keep room for the merged Island, so the World never exceeds the cap.
  const kept = sorted.slice(0, WORLD_MAX_ISLANDS - 1);
  const rest = sorted.slice(WORLD_MAX_ISLANDS - 1);
  const overflow = new Set(rest.map((island) => island.node));
  const files = rest.reduce((total, island) => total + island.files, 0);
  const merged: Candidate = {
    node: 'other',
    key: 'other',
    label: 'everything else',
    kind: 'other',
    path: '',
    files,
    subfolders: [],
  };
  return { islands: [...kept, merged], overflow };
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

function projectBridges(
  edges: readonly WorldGraphEdge[],
  remap: (key: string) => string | undefined,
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
  candidates: readonly Candidate[],
  remap: (key: string) => string | undefined,
): WorldDiagnosticCount[] {
  const counts = new Map<string, number>();
  for (const diagnostic of diagnostics) {
    const island = islandForPath(diagnostic.path, candidates);
    if (island === undefined) continue;
    const key = remap(island.node);
    if (key === undefined) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([island, count]) => ({ island, count }))
    .sort((left, right) => (left.island < right.island ? -1 : left.island > right.island ? 1 : 0));
}

/** The deepest Island whose path contains the diagnostic's file, else the root. */
function islandForPath(
  path: string | null,
  candidates: readonly Candidate[],
): Candidate | undefined {
  const root = candidates.find((island) => island.kind === 'root');
  if (path === null) return root;
  let best: Candidate | undefined;
  for (const island of candidates) {
    if (island.path === '') continue;
    if (path !== island.path && !path.startsWith(`${island.path}/`)) continue;
    if (best === undefined || island.path.length > best.path.length) best = island;
  }
  return best ?? root;
}
