import type { StoredGraphNode } from '@/api/contracts';
import { nodesByKey, type ParsedGraph } from './data';
import { compareHubNodes } from './focus';

/**
 * Pure blast-radius analysis and shortest-chain enumeration.
 *
 * No DOM, no React: zero-I/O unit testable and strictly bounded so
 * 10,000-node repositories stay interactive.
 */

export interface HopGroup {
  readonly hop: number;
  readonly nodes: readonly StoredGraphNode[];
}

export interface BlastRadiusAnalysis {
  readonly originId: string;
  readonly seedIds: ReadonlySet<string>;
  /** Shortest reverse-import hop depth per node (0 for seeds, 1 for direct, 2+ transitive). */
  readonly depths: ReadonlyMap<string, number>;
  /** Shortest-path predecessors at `depth - 1` for each downstream node. */
  readonly parents: ReadonlyMap<string, readonly string[]>;
  readonly directCount: number;
  readonly transitiveCount: number;
  readonly maxDepth: number;
  readonly hopGroups: readonly HopGroup[];
  readonly deepestNode: StoredGraphNode | null;
}

/** Prebuilt reverse-import adjacency index for fast repeated blast-radius walks. */
export interface ReverseImportIndex {
  readonly byKey: ReadonlyMap<string, StoredGraphNode>;
  readonly importers: ReadonlyMap<string, readonly string[]>;
  readonly containsParent: ReadonlyMap<string, string>;
  readonly containsChildren: ReadonlyMap<string, readonly string[]>;
  readonly fileIds: ReadonlySet<string>;
  readonly hasNonFileImportTargets: boolean;
}

const MAX_PARENTS_PER_NODE = 12;
const MAX_TRACE_WALK_VISITS = 600;

export function buildReverseImportIndex(graph: ParsedGraph): ReverseImportIndex {
  const byKey = nodesByKey(graph.nodes);
  const importerSets = new Map<string, Set<string>>();
  const containsParent = new Map<string, string>();
  const containsChildren = new Map<string, string[]>();
  const fileIds = new Set<string>();
  let hasNonFileImportTargets = false;

  for (const node of graph.nodes) {
    if (node.attributes.kind === 'file') fileIds.add(node.key);
  }

  for (const edge of graph.edges) {
    if (!byKey.has(edge.source) || !byKey.has(edge.target)) continue;
    if (edge.attributes.type === 'contains') {
      containsParent.set(edge.target, edge.source);
      const list = containsChildren.get(edge.source) ?? [];
      list.push(edge.target);
      containsChildren.set(edge.source, list);
      continue;
    }
    if (edge.attributes.type !== 'imports') continue;
    let set = importerSets.get(edge.target);
    if (set === undefined) {
      set = new Set<string>();
      importerSets.set(edge.target, set);
    }
    set.add(edge.source);
    if (!fileIds.has(edge.target)) hasNonFileImportTargets = true;
  }

  const importers = new Map<string, readonly string[]>();
  for (const [target, sources] of importerSets) {
    importers.set(target, [...sources]);
  }

  return {
    byKey,
    importers,
    containsParent,
    containsChildren,
    fileIds,
    hasNonFileImportTargets,
  };
}

function emptyAnalysis(originId: string): BlastRadiusAnalysis {
  return {
    originId,
    seedIds: new Set(),
    depths: new Map(),
    parents: new Map(),
    directCount: 0,
    transitiveCount: 0,
    maxDepth: 0,
    hopGroups: [],
    deepestNode: null,
  };
}

/**
 * Computes downstream blast radius from `originId` agreeing with
 * `blastRadiusHops` (including containment-ancestor imports for Go/Java and
 * workspace packages), while capturing shortest-path predecessors so exact
 * chains and alternate paths can be traced.
 */
export function computeBlastRadius(
  graph: ParsedGraph,
  originId: string,
  maxDepth = Number.POSITIVE_INFINITY,
  index?: ReverseImportIndex,
): BlastRadiusAnalysis {
  const idx = index ?? buildReverseImportIndex(graph);
  if (!idx.byKey.has(originId)) return emptyAnalysis(originId);

  const seeds = new Set<string>([originId]);
  if (idx.containsChildren.has(originId)) {
    const stack = [originId];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) break;
      for (const child of idx.containsChildren.get(current) ?? []) {
        if (!seeds.has(child)) {
          seeds.add(child);
          stack.push(child);
        }
      }
    }
  }

  const depths = new Map<string, number>();
  const parents = new Map<string, string[]>();
  for (const seed of seeds) {
    depths.set(seed, 0);
    parents.set(seed, []);
  }

  // Track the earliest depth at which each target was expanded and share walked
  // containment ancestors across the BFS so nested directories cannot trigger
  // O(depth * V) parent walks or repeat expansions.
  const expandedAtDepth = new Map<string, number>();
  const walkedAncestors = new Set<string>();

  const importTargetAncestors = (fileId: string): string[] => {
    if (!idx.hasNonFileImportTargets) return [];
    const ancestors: string[] = [];
    let current = idx.containsParent.get(fileId);
    while (current !== undefined && current !== fileId && !walkedAncestors.has(current)) {
      walkedAncestors.add(current);
      if (idx.importers.has(current)) ancestors.push(current);
      current = idx.containsParent.get(current);
    }
    return ancestors;
  };

  const creditImportersOf = (
    target: string,
    predecessor: string,
    depth: number,
    next: string[],
    allowSharedDepth: boolean,
  ): void => {
    const prevExpanded = expandedAtDepth.get(target);
    if (prevExpanded !== undefined) {
      if (prevExpanded < depth || !allowSharedDepth) return;
    } else {
      expandedAtDepth.set(target, depth);
    }

    for (const importer of idx.importers.get(target) ?? []) {
      const existingDepth = depths.get(importer);
      if (existingDepth === undefined) {
        depths.set(importer, depth);
        parents.set(importer, [predecessor]);
        next.push(importer);
      } else if (existingDepth === depth) {
        const list = parents.get(importer);
        if (
          list !== undefined &&
          list.length < MAX_PARENTS_PER_NODE &&
          !list.includes(predecessor)
        ) {
          list.push(predecessor);
        }
      }
    }
  };

  // Place originId first in the initial frontier so chains prefer starting at
  // the user's selected node when multiple seeds reach the same importer.
  let frontier = [originId, ...[...seeds].filter((id) => id !== originId)];
  let depth = 0;
  let maxReached = 0;

  while (frontier.length > 0 && depth < maxDepth) {
    depth += 1;
    const next: string[] = [];
    for (const current of frontier) {
      creditImportersOf(current, current, depth, next, true);
      if (!idx.fileIds.has(current)) continue;
      for (const ancestor of importTargetAncestors(current)) {
        // For containment ancestors, expand once per depth to avoid O(files * importers)
        // parent fan-out on monorepo packages.
        creditImportersOf(ancestor, current, depth, next, false);
      }
    }
    if (next.length > 0) maxReached = depth;
    frontier = next;
  }

  let directCount = 0;
  let transitiveCount = 0;
  const buckets = new Map<number, StoredGraphNode[]>();

  for (const [nodeId, nodeDepth] of depths) {
    if (nodeDepth === 0) continue;
    if (nodeDepth === 1) directCount += 1;
    else transitiveCount += 1;
    const node = idx.byKey.get(nodeId);
    if (node === undefined) continue;
    const list = buckets.get(nodeDepth) ?? [];
    list.push(node);
    buckets.set(nodeDepth, list);
  }

  const hopGroups: HopGroup[] = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hop, list]) => ({
      hop,
      nodes: list.sort(compareHubNodes),
    }));

  const deepestTransitive =
    hopGroups.length > 0 && (hopGroups.at(-1)?.hop ?? 0) >= 2
      ? (hopGroups.at(-1)?.nodes[0] ?? null)
      : null;
  const deepestAny = hopGroups.at(-1)?.nodes[0] ?? null;

  return {
    originId,
    seedIds: seeds,
    depths,
    parents,
    directCount,
    transitiveCount,
    maxDepth: maxReached,
    hopGroups,
    deepestNode: deepestTransitive ?? deepestAny,
  };
}

/**
 * Enumerates up to `maxPaths` shortest import chains from the blast-radius
 * seed to `targetId`. Each chain is `[seed, hop1, ..., targetId]` where each
 * `chain[i + 1]` directly imports `chain[i]` (or a containment ancestor of it).
 */
export function traceShortestPaths(
  graph: ParsedGraph,
  analysis: BlastRadiusAnalysis,
  targetId: string,
  maxPaths = 6,
  byKeyArg?: ReadonlyMap<string, StoredGraphNode>,
): readonly (readonly string[])[] {
  if (maxPaths <= 0) return [];
  const targetDepth = analysis.depths.get(targetId);
  if (targetDepth === undefined || targetDepth === 0) return [];

  const byKey = byKeyArg ?? nodesByKey(graph.nodes);
  const sortParents = (prevs: readonly string[]): string[] =>
    [...prevs].sort((a, b) => {
      if (a === analysis.originId && b !== analysis.originId) return -1;
      if (b === analysis.originId && a !== analysis.originId) return 1;
      const na = byKey.get(a);
      const nb = byKey.get(b);
      if (na !== undefined && nb !== undefined) return compareHubNodes(na, nb);
      return a < b ? -1 : a > b ? 1 : 0;
    });

  // Extract the primary shortest path iteratively first in O(depth) so chains
  // longer than MAX_TRACE_WALK_VISITS still trace cleanly.
  const primaryStack: string[] = [targetId];
  const primarySeen = new Set<string>([targetId]);
  let cursor = targetId;
  while (!analysis.seedIds.has(cursor)) {
    const prevs = analysis.parents.get(cursor);
    if (prevs === undefined || prevs.length === 0) break;
    const nextParent = sortParents(prevs).find((prev) => !primarySeen.has(prev));
    if (nextParent === undefined) break;
    primarySeen.add(nextParent);
    primaryStack.push(nextParent);
    cursor = nextParent;
  }

  const chains: string[][] = [];
  let primaryKey: string | null = null;
  if (analysis.seedIds.has(cursor)) {
    const primaryChain = primaryStack.reverse();
    chains.push(primaryChain);
    primaryKey = primaryChain.join('\u0000');
  }
  if (chains.length === 0 || chains.length >= maxPaths) return chains;

  const seenChains = new Set<string>(primaryKey !== null ? [primaryKey] : []);
  const stack: { prevs: readonly string[]; index: number }[] = [];
  const path: string[] = [targetId];
  const inPath = new Set<string>([targetId]);
  let visits = 0;

  const pushNode = (nodeId: string): boolean => {
    if (chains.length >= maxPaths || visits >= MAX_TRACE_WALK_VISITS) return false;
    visits += 1;
    if (analysis.seedIds.has(nodeId)) {
      const chain = [...path].reverse();
      const key = chain.join('\u0000');
      if (!seenChains.has(key)) {
        seenChains.add(key);
        chains.push(chain);
      }
      return false;
    }
    const rawPrevs = analysis.parents.get(nodeId);
    if (rawPrevs === undefined || rawPrevs.length === 0) return false;
    stack.push({ prevs: sortParents(rawPrevs), index: 0 });
    return true;
  };

  pushNode(targetId);
  while (stack.length > 0 && chains.length < maxPaths && visits < MAX_TRACE_WALK_VISITS) {
    const frame = stack[stack.length - 1];
    if (frame === undefined) break;
    if (frame.index >= frame.prevs.length) {
      stack.pop();
      const popped = path.pop();
      if (popped !== undefined) inPath.delete(popped);
      continue;
    }
    const prev = frame.prevs[frame.index];
    frame.index += 1;
    if (prev === undefined || inPath.has(prev)) continue;
    path.push(prev);
    inPath.add(prev);
    if (!pushNode(prev)) {
      path.pop();
      inPath.delete(prev);
    }
  }

  return chains;
}
