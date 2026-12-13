import type { StoredGraphBody, StoredGraphEdge, StoredGraphNode } from '@/api/contracts';

/**
 * Pure graph-data layer for the Sigma workspace: the stored snapshot becomes
 * typed nodes/edges, the default filter (file + package, imports +
 * depends_on), community colors and deterministic ring coordinates. No DOM,
 * no Sigma, no React: downstream slices (toolbar filters, inspector, layout
 * worker) build on these functions and their tests stay zero-I/O.
 */

export type GraphNodeKind = StoredGraphNode['attributes']['kind'];
export type GraphEdgeType = StoredGraphEdge['attributes']['type'];

export interface ParsedGraph {
  readonly analysisId: string;
  readonly sha: string;
  readonly truncated: boolean;
  readonly nodes: readonly StoredGraphNode[];
  readonly edges: readonly StoredGraphEdge[];
}

/** The frame-1 read: real files and packages, no folder starburst. */
export const DEFAULT_NODE_KINDS: readonly GraphNodeKind[] = ['file', 'package'];
export const DEFAULT_EDGE_TYPES: readonly GraphEdgeType[] = ['imports', 'depends_on'];

/** Every node kind and edge type the toolbar toggles can offer. */
export const ALL_NODE_KINDS: readonly GraphNodeKind[] = ['repo', 'folder', 'file', 'package'];
export const ALL_EDGE_TYPES: readonly GraphEdgeType[] = ['contains', 'imports', 'depends_on'];

export interface GraphFilter {
  readonly nodeKinds: ReadonlySet<GraphNodeKind>;
  readonly edgeTypes: ReadonlySet<GraphEdgeType>;
  /** File classes shown; empty means every class (toolbar extension point). */
  readonly fileClasses: ReadonlySet<string>;
}

export function defaultGraphFilter(): GraphFilter {
  return {
    nodeKinds: new Set(DEFAULT_NODE_KINDS),
    edgeTypes: new Set(DEFAULT_EDGE_TYPES),
    fileClasses: new Set(),
  };
}

export function parseGraphBody(body: StoredGraphBody): ParsedGraph {
  return {
    analysisId: body.analysisId,
    sha: body.sha,
    truncated: body.truncated,
    nodes: body.graph.nodes,
    edges: body.graph.edges,
  };
}

export function isNodeVisible(node: StoredGraphNode, filter: GraphFilter): boolean {
  if (!filter.nodeKinds.has(node.attributes.kind)) return false;
  if (
    node.attributes.kind === 'file' &&
    filter.fileClasses.size > 0 &&
    !filter.fileClasses.has(node.attributes.fileClass ?? '')
  ) {
    return false;
  }
  return true;
}

export function isEdgeVisible(
  edge: StoredGraphEdge,
  filter: GraphFilter,
  nodesByKey: ReadonlyMap<string, StoredGraphNode>,
): boolean {
  if (!filter.edgeTypes.has(edge.attributes.type)) return false;
  const source = nodesByKey.get(edge.source);
  const target = nodesByKey.get(edge.target);
  if (source === undefined || target === undefined) return false;
  return isNodeVisible(source, filter) && isNodeVisible(target, filter);
}

export function visibleNodes(graph: ParsedGraph, filter: GraphFilter): readonly StoredGraphNode[] {
  return graph.nodes.filter((node) => isNodeVisible(node, filter));
}

/** Deterministic community palette; index wraps, so any count stays stable. */
export const COMMUNITY_COLORS: readonly string[] = [
  '#0f766e',
  '#2563eb',
  '#b45309',
  '#7c3aed',
  '#be185d',
  '#0369a1',
  '#65a30d',
  '#c026d3',
  '#ea580c',
  '#0d9488',
  '#4f46e5',
  '#a16207',
];

export const UNCLUSTERED_COLOR = '#64748b';

export function communityColor(community: number | undefined): string {
  if (community === undefined || !Number.isFinite(community)) return UNCLUSTERED_COLOR;
  const index = Math.abs(Math.trunc(community)) % COMMUNITY_COLORS.length;
  return COMMUNITY_COLORS[index] ?? UNCLUSTERED_COLOR;
}

/** Node fill: files by `Community`, structure nodes in quiet neutrals. */
export function nodeColor(node: StoredGraphNode): string {
  switch (node.attributes.kind) {
    case 'file':
      return communityColor(node.attributes.community);
    case 'package':
      return '#334155';
    case 'repo':
      return '#0f172a';
    case 'folder':
      return '#94a3b8';
  }
}

/** Bounded, deterministic sizing: coupling grows a file node, never past 14. */
export function nodeSize(node: StoredGraphNode): number {
  switch (node.attributes.kind) {
    case 'repo':
      return 12;
    case 'package':
      return 9;
    case 'folder':
      return 6;
    case 'file': {
      const coupling = (node.attributes.importsIn ?? 0) + (node.attributes.importsOut ?? 0);
      return 3.5 + Math.min(coupling, 21) / 2;
    }
  }
}

export interface RingCoordinate {
  readonly x: number;
  readonly y: number;
}

/**
 * Deterministic community-ring start positions (frame-1 paint and
 * reduced-motion fallback): communities sit on a wide ring in id order,
 * their files on a small ring around each centre, sorted by key so the same
 * snapshot always draws the same map. Structure nodes cluster at the centre.
 */
export function assignCommunityRingCoordinates(
  nodes: readonly StoredGraphNode[],
): ReadonlyMap<string, RingCoordinate> {
  const byCommunity = new Map<number, StoredGraphNode[]>();
  const centred: StoredGraphNode[] = [];
  for (const node of nodes) {
    const community = node.attributes.community;
    if (node.attributes.kind === 'file' && typeof community === 'number') {
      const group = byCommunity.get(community) ?? [];
      group.push(node);
      byCommunity.set(community, group);
    } else {
      centred.push(node);
    }
  }

  const coordinates = new Map<string, RingCoordinate>();
  const communityIds = [...byCommunity.keys()].sort((a, b) => a - b);
  communityIds.forEach((community, communityIndex) => {
    const group = [...(byCommunity.get(community) ?? [])].sort((a, b) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
    );
    const centreAngle = (communityIndex / Math.max(1, communityIds.length)) * Math.PI * 2;
    const centreRadius = communityIds.length > 1 ? 42 : 0;
    const cx = Math.cos(centreAngle) * centreRadius;
    const cy = Math.sin(centreAngle) * centreRadius;
    const ringRadius = 4 + Math.sqrt(group.length) * 2.2;
    group.forEach((node, index) => {
      const angle = (index / Math.max(1, group.length)) * Math.PI * 2;
      coordinates.set(node.key, {
        x: cx + Math.cos(angle) * ringRadius,
        y: cy + Math.sin(angle) * ringRadius,
      });
    });
  });

  const centredSorted = [...centred].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  centredSorted.forEach((node, index) => {
    if (centredSorted.length <= 1) {
      coordinates.set(node.key, { x: 0, y: 0 });
      return;
    }
    const angle = (index / centredSorted.length) * Math.PI * 2;
    coordinates.set(node.key, { x: Math.cos(angle) * 9, y: Math.sin(angle) * 9 });
  });

  return coordinates;
}

export function nodesByKey(
  nodes: readonly StoredGraphNode[],
): ReadonlyMap<string, StoredGraphNode> {
  return new Map(nodes.map((node) => [node.key, node]));
}

/** Direct neighbours of one node over every edge type, split by direction. */
export function neighborsOf(
  graph: ParsedGraph,
  nodeId: string,
): { readonly incoming: ReadonlySet<string>; readonly outgoing: ReadonlySet<string> } {
  const incoming = new Set<string>();
  const outgoing = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.target === nodeId) incoming.add(edge.source);
    if (edge.source === nodeId) outgoing.add(edge.target);
  }
  return { incoming, outgoing };
}
