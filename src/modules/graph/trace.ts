import type { StoredGraphEdge, StoredGraphNode } from '@/api/contracts';
import {
  type GraphFilter,
  type GraphTheme,
  isNodeVisible,
  neighborsOf,
  nodesByKey,
  type ParsedGraph,
  type RingCoordinate,
} from './data';
import { compareHubNodes } from './focus';

/**
 * Pure blast-radius analysis, shortest-chain enumeration, directional edge
 * highlighting, and layered hop layout for the Sigma graph explorer.
 *
 * No Sigma, no DOM, no React — zero-I/O unit testable and strictly bounded
 * so 10,000-node repositories stay interactive.
 */

export type GraphScope = 'all' | 'near' | 'impact';
export type ImpactLayoutMode = 'map' | 'layers';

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

export interface TraceHighlights {
  readonly activeChain: readonly string[] | null;
  readonly primaryNodes: ReadonlySet<string>;
  readonly primaryEdges: ReadonlySet<string>;
  readonly altNodes: ReadonlySet<string>;
  readonly altEdges: ReadonlySet<string>;
  readonly ancestorNodes: ReadonlySet<string>;
  readonly stepByNode: ReadonlyMap<string, number>;
}

export interface LayeredColumn {
  readonly hop: number;
  readonly x: number;
  readonly count: number;
  readonly label: string;
}

export interface LayeredLayoutResult {
  readonly coordinates: ReadonlyMap<string, RingCoordinate>;
  readonly columns: readonly LayeredColumn[];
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

/**
 * Resolves the real graph edge keys and node sets for an active traced chain
 * and any alternate shortest chains. Handles both direct file-to-file imports
 * and containment-ancestor (package/folder) imports.
 */
export function resolveTraceHighlights(
  graph: ParsedGraph,
  chains: readonly (readonly string[])[],
  activeIndex: number,
): TraceHighlights {
  if (chains.length === 0) {
    return {
      activeChain: null,
      primaryNodes: new Set(),
      primaryEdges: new Set(),
      altNodes: new Set(),
      altEdges: new Set(),
      ancestorNodes: new Set(),
      stepByNode: new Map(),
    };
  }

  const clampedIndex = Number.isFinite(activeIndex)
    ? Math.min(Math.max(0, Math.trunc(activeIndex)), chains.length - 1)
    : 0;
  const activeChain = chains[clampedIndex] ?? null;
  const primaryNodes = new Set<string>(activeChain ?? []);
  const stepByNode = new Map<string, number>();
  activeChain?.forEach((nodeId, idx) => {
    stepByNode.set(nodeId, idx);
  });

  const altNodes = new Set<string>();
  const chainImporters = new Set<string>();
  chains.forEach((chain, idx) => {
    for (let i = 1; i < chain.length; i += 1) {
      const importer = chain[i];
      if (importer !== undefined) chainImporters.add(importer);
    }
    if (idx === clampedIndex) return;
    for (const nodeId of chain) {
      if (!primaryNodes.has(nodeId)) altNodes.add(nodeId);
    }
  });

  // Index direct import edges by `${source}\0${target}` for chain importers
  // and containment parents so ancestor-import links resolve to their real graph edge too.
  const directImportEdges = new Map<string, string[]>();
  const containsParent = new Map<string, string>();
  for (const edge of graph.edges) {
    if (edge.attributes.type === 'contains') {
      containsParent.set(edge.target, edge.source);
    } else if (edge.attributes.type === 'imports' && chainImporters.has(edge.source)) {
      const pairKey = `${edge.source}\u0000${edge.target}`;
      const list = directImportEdges.get(pairKey) ?? [];
      list.push(edge.key);
      directImportEdges.set(pairKey, list);
    }
  }

  const ancestorNodes = new Set<string>();

  const collectStepEdges = (
    importer: string,
    imported: string,
    edgeBucket: Set<string>,
    nodeBucket: Set<string>,
  ): void => {
    const direct = directImportEdges.get(`${importer}\u0000${imported}`);
    if (direct !== undefined) {
      for (const edgeKey of direct) edgeBucket.add(edgeKey);
      return;
    }
    // Walk up containment ancestors of `imported` for Go/Java/workspace imports.
    const seen = new Set<string>([imported]);
    let ancestor = containsParent.get(imported);
    while (ancestor !== undefined && !seen.has(ancestor)) {
      seen.add(ancestor);
      const viaAncestor = directImportEdges.get(`${importer}\u0000${ancestor}`);
      if (viaAncestor !== undefined) {
        for (const edgeKey of viaAncestor) edgeBucket.add(edgeKey);
        ancestorNodes.add(ancestor);
        nodeBucket.add(ancestor);
        return;
      }
      ancestor = containsParent.get(ancestor);
    }
  };

  const primaryEdges = new Set<string>();
  if (activeChain !== null) {
    for (let i = 0; i < activeChain.length - 1; i += 1) {
      const imported = activeChain[i];
      const importer = activeChain[i + 1];
      if (imported !== undefined && importer !== undefined) {
        collectStepEdges(importer, imported, primaryEdges, primaryNodes);
      }
    }
  }

  const altEdges = new Set<string>();
  const altAncestors = new Set<string>();
  chains.forEach((chain, idx) => {
    if (idx === clampedIndex) return;
    for (let i = 0; i < chain.length - 1; i += 1) {
      const imported = chain[i];
      const importer = chain[i + 1];
      if (imported !== undefined && importer !== undefined) {
        const temp = new Set<string>();
        collectStepEdges(importer, imported, temp, altAncestors);
        for (const edgeKey of temp) {
          if (!primaryEdges.has(edgeKey)) altEdges.add(edgeKey);
        }
      }
    }
  });
  for (const id of altAncestors) {
    if (!primaryNodes.has(id)) altNodes.add(id);
  }

  return {
    activeChain,
    primaryNodes,
    primaryEdges,
    altNodes,
    altEdges,
    ancestorNodes,
    stepByNode,
  };
}

/**
 * Computes left-to-right hop-column coordinates in graph space for Blast Radius
 * `Layers` mode. Nodes within each hop column are vertically ordered by the
 * barycenter of their `depth - 1` predecessors to minimize edge crossings.
 */
export function computeLayeredCoordinates(
  graph: ParsedGraph,
  analysis: BlastRadiusAnalysis,
  filter: GraphFilter,
): LayeredLayoutResult {
  const byKey = nodesByKey(graph.nodes);
  const buckets = new Map<number, StoredGraphNode[]>();

  for (const [nodeId, depth] of analysis.depths) {
    const node = byKey.get(nodeId);
    if (node === undefined) continue;
    if (nodeId !== analysis.originId && !isNodeVisible(node, filter)) continue;
    const list = buckets.get(depth) ?? [];
    list.push(node);
    buckets.set(depth, list);
  }

  const hops = [...buckets.keys()].sort((a, b) => a - b);
  const coordinates = new Map<string, RingCoordinate>();
  const columns: LayeredColumn[] = [];
  const yByNode = new Map<string, number>();

  const colSpacing = 70;
  const maxColHeight = 160;
  const startX = -((Math.max(1, hops.length) - 1) * colSpacing) / 2;

  hops.forEach((hop, colIndex) => {
    const x = hops.length <= 1 ? 0 : startX + colIndex * colSpacing;
    const list = buckets.get(hop) ?? [];

    if (hop === 0) {
      const sortedSeeds = [...list].sort((a, b) => {
        if (a.key === analysis.originId) return -1;
        if (b.key === analysis.originId) return 1;
        return compareHubNodes(a, b);
      });
      const step =
        sortedSeeds.length <= 1 ? 0 : Math.min(26, maxColHeight / (sortedSeeds.length - 1));
      const totalSpan = step * Math.max(0, sortedSeeds.length - 1);
      sortedSeeds.forEach((node, idx) => {
        const y = sortedSeeds.length === 1 ? 0 : totalSpan / 2 - idx * step;
        coordinates.set(node.key, { x, y });
        yByNode.set(node.key, y);
      });
    } else {
      const scored = list.map((node) => {
        const prevs = (analysis.parents.get(node.key) ?? []).filter((p) => yByNode.has(p));
        const bary =
          prevs.length > 0
            ? prevs.reduce((sum, p) => sum + (yByNode.get(p) ?? 0), 0) / prevs.length
            : 0;
        return { node, bary };
      });
      // Sort descending so higher y stays near top (Sigma y grows upward).
      scored.sort((a, b) => b.bary - a.bary || compareHubNodes(a.node, b.node));
      const count = scored.length;
      // Wide dependency layers need more than one lane to keep files selectable.
      const lanes = count <= 18 ? 1 : Math.ceil(Math.sqrt(count / 5));
      const rows = Math.ceil(count / lanes);
      const step = Math.min(24, maxColHeight / Math.max(1, rows - 1));
      const totalSpan = step * Math.max(0, rows - 1);
      const laneWidth = Math.min(11, (colSpacing * 0.56) / lanes);
      scored.forEach(({ node }, idx) => {
        const y = totalSpan / 2 - Math.floor(idx / lanes) * step;
        const laneOffset = ((idx % lanes) - (lanes - 1) / 2) * laneWidth;
        coordinates.set(node.key, { x: x + laneOffset, y });
        yByNode.set(node.key, y);
      });
    }

    columns.push({
      hop,
      x,
      count: list.length,
      label: hop === 0 ? 'Selected' : hop === 1 ? '1 hop' : `${hop} hops`,
    });
  });

  return { coordinates, columns };
}

/** Directional & trace edge colors tuned for legibility in light and dark themes. */
export const DIRECTIONAL_COLORS: Record<
  GraphTheme,
  {
    readonly out: string;
    readonly in: string;
    readonly tracePrimary: string;
    readonly traceAlt: string;
    readonly stepDown: string;
  }
> = {
  dark: {
    out: '#67b3ff',
    in: '#f5a65b',
    tracePrimary: '#ffd173',
    traceAlt: '#e08a3c',
    stepDown: '#c48952',
  },
  light: {
    out: '#2563eb',
    in: '#d97706',
    tracePrimary: '#b45309',
    traceAlt: '#f59e0b',
    stepDown: '#d97706',
  },
};

export interface GraphVisualInput {
  readonly scope: GraphScope;
  readonly selectedNodeId: string | null;
  readonly hoveredNodeId: string | null;
  readonly focusedIds: readonly string[];
  readonly blastAnalysis: BlastRadiusAnalysis | null;
  readonly trace: TraceHighlights;
}

export interface GraphVisualState {
  /** When non-null, only nodes in this set are visible (for `near` / `impact` scope). */
  readonly scopeNodes: ReadonlySet<string> | null;
  readonly active: boolean;
  readonly focusNodeId: string | null;
  readonly litNodes: ReadonlySet<string>;
  readonly outgoingEdges: ReadonlySet<string>;
  readonly incomingEdges: ReadonlySet<string>;
  readonly outgoingNodes: ReadonlySet<string>;
  readonly incomingNodes: ReadonlySet<string>;
  readonly stepDownEdges: ReadonlySet<string>;
  readonly focusSliceEdges: ReadonlySet<string>;
  readonly trace: TraceHighlights;
}

/**
 * Computes O(1) lookup sets for Sigma's node & edge reducers once per state
 * change: directional imports (blue) vs imported-by (amber), blast-radius
 * scope isolation, active/alternate shortest-chain highlights, and FocusGraph
 * slices.
 */
export function computeGraphVisualState(
  graph: ParsedGraph,
  input: GraphVisualInput,
): GraphVisualState {
  const { scope, selectedNodeId, hoveredNodeId, focusedIds, blastAnalysis, trace } = input;

  let scopeNodes: Set<string> | null = null;
  if (scope === 'near' && selectedNodeId !== null) {
    const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
    scopeNodes = new Set([selectedNodeId, ...incoming, ...outgoing]);
  } else if (scope === 'impact' && blastAnalysis !== null && blastAnalysis.depths.size > 0) {
    scopeNodes = new Set(blastAnalysis.depths.keys());
    for (const id of trace.ancestorNodes) {
      scopeNodes.add(id);
    }
  }

  const hasTrace = trace.activeChain !== null && trace.primaryNodes.size > 0;
  const focusNodeId =
    hoveredNodeId !== null && hoveredNodeId.length > 0
      ? hoveredNodeId
      : selectedNodeId !== null && selectedNodeId.length > 0
        ? selectedNodeId
        : null;

  const outgoingEdges = new Set<string>();
  const incomingEdges = new Set<string>();
  const outgoingNodes = new Set<string>();
  const incomingNodes = new Set<string>();
  const stepDownEdges = new Set<string>();
  const focusSliceEdges = new Set<string>();

  if (hasTrace) {
    const litNodes = new Set<string>([...trace.primaryNodes, ...trace.altNodes]);
    return {
      scopeNodes,
      active: true,
      focusNodeId,
      litNodes,
      outgoingEdges,
      incomingEdges,
      outgoingNodes,
      incomingNodes,
      stepDownEdges,
      focusSliceEdges,
      trace,
    };
  }

  // External FocusGraph slice (when not hovering and not inside impact scope).
  const hasExternalFocus =
    focusedIds.length > 0 &&
    (hoveredNodeId === null || hoveredNodeId.length === 0) &&
    scope !== 'impact';

  if (hasExternalFocus) {
    const litNodes = new Set<string>(focusedIds);
    if (selectedNodeId !== null) litNodes.add(selectedNodeId);
    for (const edge of graph.edges) {
      if (selectedNodeId !== null) {
        if (edge.source === selectedNodeId) {
          outgoingEdges.add(edge.key);
          outgoingNodes.add(edge.target);
        } else if (edge.target === selectedNodeId) {
          incomingEdges.add(edge.key);
          incomingNodes.add(edge.source);
        }
      }
      if (litNodes.has(edge.source) && litNodes.has(edge.target)) {
        focusSliceEdges.add(edge.key);
      }
    }
    return {
      scopeNodes,
      active: true,
      focusNodeId: selectedNodeId,
      litNodes,
      outgoingEdges,
      incomingEdges,
      outgoingNodes,
      incomingNodes,
      stepDownEdges,
      focusSliceEdges,
      trace,
    };
  }

  if (scope === 'impact' && blastAnalysis !== null && blastAnalysis.depths.size > 0) {
    const litNodes = new Set<string>();
    const activeCenter = focusNodeId ?? blastAnalysis.originId;
    litNodes.add(activeCenter);

    for (const edge of graph.edges) {
      const fromDepth = blastAnalysis.depths.get(edge.source);
      const toDepth = blastAnalysis.depths.get(edge.target);
      if (edge.source === activeCenter && (scopeNodes === null || scopeNodes.has(edge.target))) {
        outgoingEdges.add(edge.key);
        outgoingNodes.add(edge.target);
        litNodes.add(edge.target);
      } else if (
        edge.target === activeCenter &&
        (scopeNodes === null || scopeNodes.has(edge.source))
      ) {
        incomingEdges.add(edge.key);
        incomingNodes.add(edge.source);
        litNodes.add(edge.source);
      }
      if (
        edge.attributes.type === 'imports' &&
        fromDepth !== undefined &&
        toDepth !== undefined &&
        fromDepth === toDepth + 1
      ) {
        stepDownEdges.add(edge.key);
      }
    }

    // In impact mode without a hover/trace, keep every blast-radius node lit so
    // the full ripple is legible; hovering narrows focus to that node's edges.
    const isHovering = hoveredNodeId !== null && hoveredNodeId.length > 0;
    if (!isHovering) {
      for (const id of blastAnalysis.depths.keys()) litNodes.add(id);
    }

    return {
      scopeNodes,
      active: isHovering,
      focusNodeId: activeCenter,
      litNodes,
      outgoingEdges,
      incomingEdges,
      outgoingNodes,
      incomingNodes,
      stepDownEdges,
      focusSliceEdges,
      trace,
    };
  }

  if (focusNodeId !== null) {
    const litNodes = new Set<string>([focusNodeId]);
    for (const edge of graph.edges) {
      if (edge.source === focusNodeId) {
        outgoingEdges.add(edge.key);
        outgoingNodes.add(edge.target);
        litNodes.add(edge.target);
      }
      if (edge.target === focusNodeId) {
        incomingEdges.add(edge.key);
        incomingNodes.add(edge.source);
        litNodes.add(edge.source);
      }
    }
    return {
      scopeNodes,
      active: true,
      focusNodeId,
      litNodes,
      outgoingEdges,
      incomingEdges,
      outgoingNodes,
      incomingNodes,
      stepDownEdges,
      focusSliceEdges,
      trace,
    };
  }

  return {
    scopeNodes,
    active: false,
    focusNodeId: null,
    litNodes: new Set(),
    outgoingEdges,
    incomingEdges,
    outgoingNodes,
    incomingNodes,
    stepDownEdges,
    focusSliceEdges,
    trace,
  };
}

export function isEdgeInScope(
  edge: StoredGraphEdge,
  scopeNodes: ReadonlySet<string> | null,
): boolean {
  if (scopeNodes === null) return true;
  return scopeNodes.has(edge.source) && scopeNodes.has(edge.target);
}
