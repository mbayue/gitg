import { MultiDirectedGraph } from 'graphology';
import type { StoredGraphBody, StoredGraphEdge, StoredGraphNode } from '@/api/contracts';

/**
 * Pure graph-data layer for the Sigma workspace: the stored snapshot becomes
 * typed nodes/edges, the default filter (file + folder, entry + source files,
 * imports + depends_on + contains), community colors and deterministic ring coordinates. No DOM,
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

/** The frame-1 read: entry and source files grouped by folder structure. */
export const DEFAULT_NODE_KINDS: readonly GraphNodeKind[] = ['file', 'folder'];
export const DEFAULT_EDGE_TYPES: readonly GraphEdgeType[] = ['imports', 'depends_on'];
export const DEFAULT_FILE_CLASSES: readonly string[] = ['entry', 'source'];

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
  const edgeTypes = new Set<GraphEdgeType>(DEFAULT_EDGE_TYPES);
  if (DEFAULT_NODE_KINDS.includes('folder') || DEFAULT_NODE_KINDS.includes('repo')) {
    edgeTypes.add('contains');
  }
  return {
    nodeKinds: new Set(DEFAULT_NODE_KINDS),
    edgeTypes,
    fileClasses: new Set(DEFAULT_FILE_CLASSES),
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

/** Deterministic community palette per theme; index wraps, so any count stays stable. */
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

export const COMMUNITY_COLORS_BY_THEME: Record<GraphTheme, readonly string[]> = {
  light: COMMUNITY_COLORS,
  dark: [
    '#2dd4bf',
    '#60a5fa',
    '#f59e0b',
    '#a78bfa',
    '#f472b6',
    '#38bdf8',
    '#a3e635',
    '#e879f9',
    '#fb923c',
    '#34d399',
    '#818cf8',
    '#facc15',
  ],
};

export const UNCLUSTERED_COLOR = '#64748b';

export function communityColor(community: number | undefined, theme: GraphTheme = 'light'): string {
  if (community === undefined || !Number.isFinite(community)) return UNCLUSTERED_COLOR;
  const palette = COMMUNITY_COLORS_BY_THEME[theme];
  const index = Math.abs(Math.trunc(community)) % palette.length;
  return palette[index] ?? UNCLUSTERED_COLOR;
}

/** Node fill: files by `Community`, structure nodes in crisp per-theme architectural neutrals. */
export function nodeColor(node: StoredGraphNode, theme: GraphTheme = 'light'): string {
  switch (node.attributes.kind) {
    case 'file':
      return communityColor(node.attributes.community, theme);
    case 'package':
      return theme === 'dark' ? '#cbd5e1' : '#334155';
    case 'repo':
      return theme === 'dark' ? '#e2e8f0' : '#0f172a';
    case 'folder':
      return '#94a3b8';
  }
}

/** Bounded, deterministic sizing: coupling grows a file node (capped), structure nodes stay fixed. */
export function nodeSize(node: StoredGraphNode): number {
  switch (node.attributes.kind) {
    case 'repo':
      return 9;
    case 'package':
      return 7;
    case 'folder':
      return 4.5;
    case 'file': {
      const coupling = (node.attributes.importsIn ?? 0) + (node.attributes.importsOut ?? 0);
      return 3.2 + Math.min(coupling, 18) * 0.35;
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
    const centreRadius = communityIds.length > 1 ? 60 : 0;
    const cx = Math.cos(centreAngle) * centreRadius;
    const cy = Math.sin(centreAngle) * centreRadius;
    const ringRadius = 8 + Math.sqrt(group.length) * 4;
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
    coordinates.set(node.key, { x: Math.cos(angle) * 14, y: Math.sin(angle) * 14 });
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

/** Attributes of one display node (Sigma-ready, graphology-carried). */
export interface SigmaNodeAttrs extends Record<string, unknown> {
  x: number;
  y: number;
  size: number;
  color: string;
  label: string;
  kind: StoredGraphNode['attributes']['kind'];
  path: string;
  fileClass: string;
}

/** Attributes of one display edge. */
export interface SigmaEdgeAttrs extends Record<string, unknown> {
  type: StoredGraphEdge['attributes']['type'];
  color: string;
  size: number;
}

/** Theme axis for the pure color helpers; mirrors `@/modules/theme` structurally so this layer stays DOM-free. */
export type GraphTheme = 'light' | 'dark';

/** Legible per-theme edge fills: `contains` recedes, `imports`/`depends_on` carry direction. */
export const EDGE_COLORS_BY_THEME: Record<GraphTheme, Record<GraphEdgeType, string>> = {
  dark: { imports: '#7c93a8', depends_on: '#2dd4bf', contains: '#475569' },
  light: { imports: '#64748b', depends_on: '#0f766e', contains: '#94a3b8' },
};

/** Light-theme defaults carried on display edges before the theme-aware reducer runs. */
export const EDGE_COLORS: Record<string, string> = { ...EDGE_COLORS_BY_THEME.light };

export function edgeBaseColor(type: GraphEdgeType, theme: GraphTheme): string {
  return EDGE_COLORS_BY_THEME[theme][type];
}

export function edgeBaseSize(type: GraphEdgeType): number {
  return type === 'contains' ? 0.7 : 1.2;
}

/**
 * Dims a fill toward the theme backdrop (72% blend) so highlighted-out
 * nodes/edges recede instead of brightening. Unparseable fills collapse
 * onto the backdrop itself.
 */
export function fadedColor(hex: string, theme: GraphTheme): string {
  const targetHex = theme === 'dark' ? '0f1f2a' : 'dbe4e8';
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (match === null) return `#${targetHex}`;
  const value = Number.parseInt(match[1] ?? targetHex, 16);
  const target = Number.parseInt(targetHex, 16);
  const mix = (from: number, to: number): number => Math.round(from + (to - from) * 0.72);
  const r = mix((value >> 16) & 255, (target >> 16) & 255);
  const g = mix((value >> 8) & 255, (target >> 8) & 255);
  const b = mix(value & 255, target & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

/**
 * Builds a fresh display graph from a parsed snapshot: ring coordinates,
 * community colors and bounded sizes. Called inside the Sigma effect on
 * every mount, so a React Strict Mode remount (mount, cleanup, mount with
 * the same memo) always starts from a full instance instead of a cleared one.
 */
export function buildDisplayGraph(
  graph: ParsedGraph,
): MultiDirectedGraph<SigmaNodeAttrs, SigmaEdgeAttrs> {
  const coordinates = assignCommunityRingCoordinates(graph.nodes);
  const display = new MultiDirectedGraph<SigmaNodeAttrs, SigmaEdgeAttrs>();
  for (const node of graph.nodes) {
    const position = coordinates.get(node.key) ?? { x: 0, y: 0 };
    display.addNode(node.key, {
      x: position.x,
      y: position.y,
      size: nodeSize(node),
      color: nodeColor(node),
      label: node.attributes.label,
      kind: node.attributes.kind,
      path: node.attributes.path,
      fileClass: node.attributes.fileClass ?? '',
    });
  }
  for (const edge of graph.edges) {
    if (!display.hasNode(edge.source) || !display.hasNode(edge.target)) continue;
    display.addEdgeWithKey(edge.key, edge.source, edge.target, {
      type: edge.attributes.type,
      color: edgeBaseColor(edge.attributes.type, 'light'),
      size: edgeBaseSize(edge.attributes.type),
    });
  }
  return display;
}

export function edgesByKey(
  edges: readonly StoredGraphEdge[],
): ReadonlyMap<string, StoredGraphEdge> {
  return new Map(edges.map((edge) => [edge.key, edge]));
}

export interface HighlightState {
  readonly hoveredNodeId: string | null;
  readonly selectedNodeId: string | null;
  readonly focusedIds: readonly string[];
}

export interface HighlightSets {
  readonly active: boolean;
  readonly nodes: ReadonlySet<string>;
  readonly edges: ReadonlySet<string>;
}

/**
 * The highlighted node/edge sets for one hover/selection/focus state,
 * computed in a single edge pass when the state changes. Reducers consult
 * these sets per frame with O(1) lookups instead of rescanning every edge
 * for every node. An edge is highlighted when either endpoint is.
 */
export function highlightSets(graph: ParsedGraph, state: HighlightState): HighlightSets {
  let seed: Set<string> | null = null;
  if (state.hoveredNodeId !== null && state.hoveredNodeId.length > 0) {
    const { incoming, outgoing } = neighborsOf(graph, state.hoveredNodeId);
    seed = new Set([state.hoveredNodeId, ...incoming, ...outgoing]);
  } else if (state.focusedIds.length > 0) {
    seed = new Set(state.focusedIds);
  } else if (state.selectedNodeId !== null && state.selectedNodeId.length > 0) {
    seed = new Set([state.selectedNodeId]);
  }
  if (seed === null) {
    return { active: false, nodes: new Set<string>(), edges: new Set<string>() };
  }
  const edges = new Set<string>();
  for (const edge of graph.edges) {
    if (seed.has(edge.source) || seed.has(edge.target)) edges.add(edge.key);
  }
  return { active: true, nodes: seed, edges };
}

export interface CameraTarget {
  readonly x: number;
  readonly y: number;
  readonly ratio: number;
}

/**
 * Center and zoom ratio in Sigma's `[0, 1] x [0, 1]` framed graph space
 * enclosing every finite point with margin, or `null` when no point is
 * finite.
 *
 * Sigma lays the framed graph out isotropically against the stage's
 * smaller usable side, so one framed unit costs that many pixels on both
 * axes and a camera `ratio` divides them. A span therefore only needs
 * `span * (smaller side) / ratio <= its own side`, i.e. in landscape
 * (`aspect = width / height > 1`) `ratio >= spanY` and `ratio >= spanX /
 * aspect`, transposed in portrait. Without an aspect the square-stage
 * rule (`max span`) applies. The ratio is clamped to `0.2..1`: below
 * `0.2` a single node would fill the stage, above `1` the whole graph
 * is already shown.
 */
export function framedCameraTarget(
  points: readonly RingCoordinate[],
  aspect?: number,
): CameraTarget | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let found = false;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    found = true;
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  if (!found) return null;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const usable = aspect !== undefined && Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const needed = usable >= 1 ? Math.max(spanY, spanX / usable) : Math.max(spanX, spanY * usable);
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    ratio: Math.min(1, Math.max(0.2, needed * 1.35)),
  };
}

/**
 * The smallest Sigma node size, in node-size units, whose drawn radius
 * still reaches `targetPx` CSS pixels at the current camera: at framing a
 * size renders as `sigma.scaleSize(size)` px (`itemSizesReference:
 * "positions"`), so the floor divides the target by that per-unit scale.
 * A non-positive scale (or target) disables the floor.
 */
export function minNodeSizeForScale(targetPx: number, scalePerUnit: number): number {
  if (!(targetPx > 0) || !(scalePerUnit > 0)) return 0;
  return targetPx / scalePerUnit;
}

/** True when a Sigma v4 camera sits at `DEFAULT_CAMERA_STATE` (`0.5, 0.5, ratio 1, angle 0`). */
export function isPristineCameraState(camera: {
  readonly x: number;
  readonly y: number;
  readonly ratio: number;
  readonly angle: number;
}): boolean {
  return (
    Math.abs(camera.x - 0.5) < 1e-6 &&
    Math.abs(camera.y - 0.5) < 1e-6 &&
    Math.abs(camera.ratio - 1) < 1e-6 &&
    Math.abs(camera.angle) < 1e-6
  );
}
