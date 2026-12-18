import type { StoredGraphNode } from '@/api/contracts';
import {
  DEFAULT_EDGE_TYPES,
  DEFAULT_FILE_CLASSES,
  DEFAULT_NODE_KINDS,
  type GraphEdgeType,
  type GraphFilter,
  type GraphNodeKind,
  type GraphTheme,
  nodeColor,
  nodeSize,
  type ParsedGraph,
  visibleNodes,
} from './data';

/**
 * Pure `Overlay`, filter-builder and search helpers for the graph toolbar:
 * the Complexity encoding painted from stored `FileMetrics`, node-kind /
 * file-class filter construction (the `Folders` toggle also turns on
 * `contains` edges), search-and-jump matching, and the deterministic
 * workspace URL search-param parsing/serialization. No Sigma, no DOM, no
 * React, so unit tests stay zero-I/O.
 */

/** File classes offered by the toolbar, mirrored from the graph engine. */
export const GRAPH_FILE_CLASSES = [
  'entry',
  'source',
  'test',
  'config',
  'doc',
  'asset',
  'other',
] as const;

export type GraphFileClass = (typeof GRAPH_FILE_CLASSES)[number];

export const GRAPH_FILE_CLASS_LABELS: Record<GraphFileClass, string> = {
  entry: 'Entry',
  source: 'Source',
  test: 'Test',
  config: 'Config',
  doc: 'Doc',
  asset: 'Asset',
  other: 'Other',
};

export function isGraphFileClass(value: string): value is GraphFileClass {
  return (GRAPH_FILE_CLASSES as readonly string[]).includes(value);
}

/** Human-readable singular labels for `GraphNodeKind` badges and readouts. */
export const NODE_KIND_LABELS: Record<GraphNodeKind, string> = {
  file: 'File',
  folder: 'Folder',
  package: 'Package',
  repo: 'Repository',
};

/** Formats a `GraphNodeKind` into a user-facing label. */
export function formatNodeKindLabel(kind: GraphNodeKind): string {
  return NODE_KIND_LABELS[kind];
}

/** Formats a raw file-class string into a user-facing label. */
export function formatFileClassLabel(fileClass: string): string {
  return isGraphFileClass(fileClass) ? GRAPH_FILE_CLASS_LABELS[fileClass] : fileClass;
}

/** Node kinds the toolbar can toggle and the URL can persist. */
export const WORKSPACE_NODE_KINDS: readonly GraphNodeKind[] = ['file', 'package', 'folder'];

export type GraphColorBy = 'community' | 'complexity';
export type GraphSizeBy = 'imports' | 'complexity';

export interface GraphOverlay {
  readonly colorBy: GraphColorBy;
  readonly sizeBy: GraphSizeBy;
}

export const DEFAULT_OVERLAY: GraphOverlay = { colorBy: 'community', sizeBy: 'imports' };

export function parseColorBy(value: string | undefined): GraphColorBy {
  return value === 'complexity' ? 'complexity' : 'community';
}

export function parseSizeBy(value: string | undefined): GraphSizeBy {
  return value === 'complexity' ? 'complexity' : 'imports';
}

/** The stored complexity score of a node, or `null` when it carries no `FileMetrics`. */
export function complexityScoreOf(node: StoredGraphNode): number | null {
  const score = node.attributes.metrics?.complexityScore;
  return typeof score === 'number' && Number.isFinite(score) && score >= 0 ? score : null;
}

export interface ComplexityRange {
  readonly min: number;
  readonly max: number;
}

/** Min/max complexity over every node that carries metrics; `null` when none do. */
export function complexityRange(nodes: readonly StoredGraphNode[]): ComplexityRange | null {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    const score = complexityScoreOf(node);
    if (score === null) continue;
    if (score < min) min = score;
    if (score > max) max = score;
  }
  return Number.isFinite(min) ? { min, max } : null;
}

/**
 * The node's complexity normalized to `0..1` against `range` (midpoint when
 * every score is equal). Without a range a saturating squash keeps single
 * nodes bounded. `null` exactly when the node has no score.
 */
export function normalizedComplexity(
  node: StoredGraphNode,
  range?: ComplexityRange | null,
): number | null {
  const score = complexityScoreOf(node);
  if (score === null) return null;
  if (range === null || range === undefined) return score / (score + 10);
  if (range.max <= range.min) return 0.5;
  const t = (score - range.min) / (range.max - range.min);
  return Math.min(1, Math.max(0, t));
}

/** Three-stop readable ramps (low → mid → high) for the Complexity `Overlay`. */
export const COMPLEXITY_COLOR_STOPS: Record<GraphTheme, readonly string[]> = {
  light: ['#0f766e', '#d97706', '#b42318'],
  dark: ['#2dd4bf', '#f2c15c', '#ff8f85'],
};

/** Fill for a file with no complexity score under the Complexity encoding. */
export const COMPLEXITY_MISSING_COLORS: Record<GraphTheme, string> = {
  light: '#64748b',
  dark: '#8fa3b8',
};

function interpolateHex(from: string, to: string, t: number): string {
  const parse = (hex: string): number => Number.parseInt(hex.slice(1), 16);
  const a = parse(from);
  const b = parse(to);
  const mix = (shift: number): number =>
    Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * t);
  const r = mix(16);
  const g = mix(8);
  const bl = mix(0);
  return `#${((r << 16) | (g << 8) | bl).toString(16).padStart(6, '0')}`;
}

/**
 * Complexity-ramp fill for one node. Structure nodes without metrics keep
 * their quiet structural fill; files without metrics read as neutral grey so
 * "unmeasured" never masquerades as a `Community` color.
 */
export function complexityColor(
  node: StoredGraphNode,
  theme: GraphTheme,
  range?: ComplexityRange | null,
): string {
  const t = normalizedComplexity(node, range);
  if (t === null) {
    return node.attributes.kind === 'file'
      ? COMPLEXITY_MISSING_COLORS[theme]
      : nodeColor(node, theme);
  }
  const stops = COMPLEXITY_COLOR_STOPS[theme];
  const first = stops[0] ?? '#64748b';
  const mid = stops[1] ?? first;
  const last = stops[2] ?? mid;
  return t < 0.5 ? interpolateHex(first, mid, t * 2) : interpolateHex(mid, last, t * 2 - 1);
}

/** Bounded complexity size (`3.2..9.5`); unmeasured nodes fall back to the imports size. */
export function complexitySize(node: StoredGraphNode, range?: ComplexityRange | null): number {
  const t = normalizedComplexity(node, range);
  if (t === null) return nodeSize(node);
  return 3.2 + t * 6.3;
}

/** Node fill under an `Overlay`: Community colors or the Complexity ramp. */
export function overlayNodeColor(
  node: StoredGraphNode,
  overlay: GraphOverlay,
  theme: GraphTheme,
  range?: ComplexityRange | null,
): string {
  return overlay.colorBy === 'complexity'
    ? complexityColor(node, theme, range)
    : nodeColor(node, theme);
}

/** Node size under an `Overlay`: imports-bounded or complexity-bounded. */
export function overlayNodeSize(
  node: StoredGraphNode,
  overlay: GraphOverlay,
  range?: ComplexityRange | null,
): number {
  return overlay.sizeBy === 'complexity' ? complexitySize(node, range) : nodeSize(node);
}

/**
 * Builds a `GraphFilter` from toolbar state. Defaults to files and folders
 * (enabling `contains` edges so the folder tree actually connects) and entry +
 * source file classes. An empty `fileClasses` iterable shows every class.
 */
export function buildGraphFilter(options?: {
  readonly kinds?: Iterable<GraphNodeKind>;
  readonly fileClasses?: Iterable<string>;
}): GraphFilter {
  const kinds = options?.kinds === undefined ? [...DEFAULT_NODE_KINDS] : [...options.kinds];
  const edgeTypes = new Set<GraphEdgeType>(DEFAULT_EDGE_TYPES);
  if (kinds.includes('folder') || kinds.includes('repo')) edgeTypes.add('contains');
  return {
    nodeKinds: new Set(kinds),
    edgeTypes,
    fileClasses: new Set(
      options?.fileClasses === undefined ? DEFAULT_FILE_CLASSES : options.fileClasses,
    ),
  };
}

/**
 * Toggles one node kind. The last active kind stays on: an empty set would
 * serialize to no URL param and parse back as the default kinds.
 */
export function toggleNodeKind(filter: GraphFilter, kind: GraphNodeKind): GraphFilter {
  const kinds = new Set(filter.nodeKinds);
  if (kinds.has(kind)) {
    if (kinds.size === 1) return filter;
    kinds.delete(kind);
  } else {
    kinds.add(kind);
  }
  return buildGraphFilter({ kinds, fileClasses: filter.fileClasses });
}

export function toggleFileClass(filter: GraphFilter, fileClass: GraphFileClass): GraphFilter {
  const classes = new Set<string>(filter.fileClasses);
  if (classes.has(fileClass)) {
    classes.delete(fileClass);
  } else {
    classes.add(fileClass);
  }
  return buildGraphFilter({ kinds: filter.nodeKinds, fileClasses: classes });
}

/** What clicking a file-class chip does next, so its hint can say so. */
export type FileClassChipAction = 'only' | 'hide' | 'show' | 'all';

export interface FileClassChipState {
  /** True when files of this class are visible (an empty set shows every class). */
  readonly pressed: boolean;
  readonly action: FileClassChipAction;
}

/**
 * The truthful pressed state and next action of one file-class chip under
 * `toggleFileClass`. An empty class set means every class is shown, so every
 * chip reads pressed and a click narrows to that class only; removing the
 * last picked class returns to every class.
 */
export function fileClassChipState(
  filter: GraphFilter,
  fileClass: GraphFileClass,
): FileClassChipState {
  if (filter.fileClasses.size === 0) return { pressed: true, action: 'only' };
  if (!filter.fileClasses.has(fileClass)) return { pressed: false, action: 'show' };
  return { pressed: true, action: filter.fileClasses.size === 1 ? 'all' : 'hide' };
}

function searchRank(node: StoredGraphNode, query: string): number | null {
  const label = node.attributes.label.toLowerCase();
  const path = node.attributes.path.toLowerCase();
  if (label === query || path === query) return 0;
  if (label.startsWith(query)) return 1;
  const segments = path.split('/');
  if (path.startsWith(query) || segments.some((segment) => segment.startsWith(query))) return 2;
  if (label.includes(query)) return 3;
  if (path.includes(query)) return 4;
  return null;
}

/**
 * Search-and-jump matcher: visible nodes under `filter` (or every file and
 * package when no filter is given), matched case-insensitively by label and
 * full path. Exact and prefix matches rank first; ties break by label, path
 * and key so results are deterministic.
 */
export function searchGraphNodes(
  graph: ParsedGraph,
  query: string,
  filter?: GraphFilter,
  limit = 8,
): readonly StoredGraphNode[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0 || limit <= 0) return [];
  const candidates =
    filter === undefined
      ? graph.nodes.filter(
          (node) => node.attributes.kind === 'file' || node.attributes.kind === 'package',
        )
      : visibleNodes(graph, filter);
  const ranked: { node: StoredGraphNode; rank: number }[] = [];
  for (const node of candidates) {
    const rank = searchRank(node, needle);
    if (rank !== null) ranked.push({ node, rank });
  }
  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const labelA = a.node.attributes.label.toLowerCase();
    const labelB = b.node.attributes.label.toLowerCase();
    if (labelA !== labelB) return labelA < labelB ? -1 : 1;
    const pathA = a.node.attributes.path.toLowerCase();
    const pathB = b.node.attributes.path.toLowerCase();
    if (pathA !== pathB) return pathA < pathB ? -1 : 1;
    return a.node.key < b.node.key ? -1 : a.node.key > b.node.key ? 1 : 0;
  });
  return ranked.slice(0, limit).map((entry) => entry.node);
}

function parseListParam(
  value: string | readonly string[] | undefined,
  allowed: readonly string[],
): string[] | undefined {
  const raw = value === undefined ? [] : typeof value === 'string' ? value.split(',') : [...value];
  const wanted = new Set(
    raw.map((entry) => entry.trim()).filter((entry) => allowed.includes(entry)),
  );
  if (wanted.size === 0) return undefined;
  // Canonical order regardless of input order, so shared links are stable.
  return allowed.filter((entry) => wanted.has(entry));
}

/** Parses the persisted `kinds` param; invalid entries drop, empty means default. */
export function parseNodeKindsParam(
  value: string | readonly string[] | undefined,
): readonly GraphNodeKind[] | undefined {
  return parseListParam(value, WORKSPACE_NODE_KINDS) as readonly GraphNodeKind[] | undefined;
}

export function isDefaultNodeKinds(kinds: Iterable<GraphNodeKind>): boolean {
  const wanted = new Set(kinds);
  return (
    wanted.size === DEFAULT_NODE_KINDS.length &&
    DEFAULT_NODE_KINDS.every((kind) => wanted.has(kind))
  );
}

export function isDefaultFileClasses(classes: Iterable<string>): boolean {
  const wanted = new Set(classes);
  return (
    wanted.size === DEFAULT_FILE_CLASSES.length &&
    DEFAULT_FILE_CLASSES.every((entry) => wanted.has(entry))
  );
}

/** Parses the persisted `classes` param; `'all'` means every class, invalid/empty falls back to default. */
export function parseFileClassesParam(
  value: string | readonly string[] | undefined,
): readonly GraphFileClass[] | undefined {
  if (typeof value === 'string' && value.trim() === 'all') return [];
  if (Array.isArray(value) && value.length === 1 && value[0]?.trim() === 'all') return [];
  return parseListParam(value, GRAPH_FILE_CLASSES) as readonly GraphFileClass[] | undefined;
}

export function serializeNodeKindsParam(kinds: Iterable<GraphNodeKind>): string | undefined {
  const wanted = new Set(kinds);
  const ordered = WORKSPACE_NODE_KINDS.filter((kind) => wanted.has(kind));
  if (ordered.length === 0 || isDefaultNodeKinds(ordered)) {
    return undefined;
  }
  return ordered.join(',');
}

export function serializeFileClassesParam(classes: Iterable<string>): string | undefined {
  const wanted = new Set(classes);
  if (wanted.size === 0) return 'all';
  const ordered = GRAPH_FILE_CLASSES.filter((entry) => wanted.has(entry));
  if (ordered.length === 0 || isDefaultFileClasses(ordered)) {
    return undefined;
  }
  return ordered.join(',');
}

/** Resolves persisted URL params into the active filter (defaults applied). */
export function filterFromSearchParams(params: {
  readonly kinds?: string | readonly string[];
  readonly classes?: string | readonly string[];
}): GraphFilter {
  return buildGraphFilter({
    kinds: parseNodeKindsParam(params.kinds) ?? DEFAULT_NODE_KINDS,
    fileClasses: parseFileClassesParam(params.classes) ?? DEFAULT_FILE_CLASSES,
  });
}

/** Resolves persisted URL params into the active `Overlay` (defaults applied). */
export function overlayFromSearchParams(params: {
  readonly colorBy?: string;
  readonly sizeBy?: string;
}): GraphOverlay {
  return { colorBy: parseColorBy(params.colorBy), sizeBy: parseSizeBy(params.sizeBy) };
}
