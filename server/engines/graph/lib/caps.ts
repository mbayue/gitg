import { ancestorDirectories, compareStrings } from './paths';
import type {
  Graph,
  GraphDiagnostic,
  GraphDiagnosticCode,
  GraphEngineInputFile,
  GraphFileClass,
  GraphLimits,
} from './types';

/** Named production caps from the M4 spec. */
export const MAX_GRAPH_NODES = 15_000;
export const MAX_GRAPH_EDGES = 100_000;

const MESSAGES: Record<GraphDiagnosticCode, string> = {
  graph_nodes_capped: 'The graph exceeded the node limit; the lowest-priority files were omitted.',
  graph_edges_capped: 'The graph exceeded the edge limit; the lightest edges were omitted.',
};

/** A cap must be a whole number of at least one; anything else cannot bound a graph. */
function assertPositiveIntegerLimit(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `Invalid graph limits: ${name} must be an integer of at least 1 (received ${String(value)}).`,
    );
  }
}

/**
 * The one place a graph build records a cap: it accumulates omitted counts,
 * flips `truncated`, and records each diagnostic code once.
 */
export class GraphCapTracker {
  readonly limits: GraphLimits;
  readonly diagnostics: GraphDiagnostic[] = [];
  truncated = false;
  omittedNodes = 0;
  omittedEdges = 0;

  readonly #reported = new Set<GraphDiagnosticCode>();

  constructor(limits: Partial<GraphLimits> = {}) {
    this.limits = {
      maxNodes: limits.maxNodes ?? MAX_GRAPH_NODES,
      maxEdges: limits.maxEdges ?? MAX_GRAPH_EDGES,
    };

    assertPositiveIntegerLimit('maxNodes', this.limits.maxNodes);
    assertPositiveIntegerLimit('maxEdges', this.limits.maxEdges);

    // `contains` edges are bounded by the node cap (`nodes - 1`), not trimmed
    // by the edge cap, so a graph cannot fit its containment tree when
    // `maxEdges` is smaller than that bound.
    if (this.limits.maxEdges < this.limits.maxNodes - 1) {
      throw new Error(
        `Invalid graph limits: maxEdges (${this.limits.maxEdges}) must be at least maxNodes - 1 (${this.limits.maxNodes - 1}).`,
      );
    }
  }

  omitNodes(count: number): void {
    if (count <= 0) return;
    this.omittedNodes += count;
    this.#mark('graph_nodes_capped');
  }

  omitEdges(count: number): void {
    if (count <= 0) return;
    this.omittedEdges += count;
    this.#mark('graph_edges_capped');
  }

  /** Record the cap outcome on the graph attributes, before serialization. */
  report(graph: Graph): void {
    graph.setAttribute('truncated', this.truncated);
    graph.setAttribute('omittedNodes', this.omittedNodes);
    graph.setAttribute('omittedEdges', this.omittedEdges);
  }

  #mark(code: GraphDiagnosticCode): void {
    this.truncated = true;
    if (this.#reported.has(code)) return;
    this.#reported.add(code);
    this.diagnostics.push({ path: null, code, message: MESSAGES[code] });
  }
}

/**
 * Keep priority for file classes: lower numbers survive a node cap. Generated
 * and vendored code (`other`), assets, docs and tests go before source and
 * manifests, so the architectural skeleton is what remains.
 */
const FILE_CLASS_PRIORITY: Record<GraphFileClass, number> = {
  entry: 0,
  source: 1,
  config: 1,
  test: 2,
  doc: 3,
  asset: 4,
  other: 5,
};

/**
 * Negative when `a` is dropped before `b`: lower keep priority first, then the
 * lexicographically greater path, so the survivors keep path order.
 */
function compareDropFirst(a: GraphEngineInputFile, b: GraphEngineInputFile): number {
  const byPriority = FILE_CLASS_PRIORITY[b.fileClass] - FILE_CLASS_PRIORITY[a.fileClass];
  if (byPriority !== 0) return byPriority;
  return compareStrings(b.path, a.path);
}

export interface NodeCapResult {
  readonly files: readonly GraphEngineInputFile[];
  readonly omittedNodes: number;
}

interface FileWithAncestors {
  readonly file: GraphEngineInputFile;
  readonly ancestors: readonly string[];
}

/**
 * Apply the node cap while collecting. Node count is `1 + directories + files`,
 * so dropping the lowest-priority files (then greatest paths) and any folders
 * they empty is a single sorted pass: O(n log n) instead of rescanning the
 * directory set once per dropped file.
 */
export function applyNodeCap(
  files: readonly GraphEngineInputFile[],
  maxNodes: number,
): NodeCapResult {
  if (files.length === 0) return { files: [], omittedNodes: 0 };

  const sorted = [...files].sort((a, b) => compareStrings(a.path, b.path));
  const directoryFileCounts = new Map<string, number>();
  let directoryCount = 0;

  const candidates: FileWithAncestors[] = sorted.map((file) => {
    const ancestors = ancestorDirectories(file.path);
    for (const directory of ancestors) {
      const count = directoryFileCounts.get(directory);
      if (count === undefined) {
        directoryFileCounts.set(directory, 1);
        directoryCount += 1;
      } else {
        directoryFileCounts.set(directory, count + 1);
      }
    }
    return { file, ancestors };
  });

  const initialNodes = 1 + directoryCount + sorted.length;
  if (initialNodes <= maxNodes) return { files: sorted, omittedNodes: 0 };

  const dropOrder = [...candidates].sort((a, b) => compareDropFirst(a.file, b.file));
  const dropped = new Set<string>();
  let keptFiles = sorted.length;
  let totalNodes = initialNodes;

  for (const candidate of dropOrder) {
    if (totalNodes <= maxNodes) break;

    dropped.add(candidate.file.path);
    keptFiles -= 1;
    for (const directory of candidate.ancestors) {
      const remaining = (directoryFileCounts.get(directory) ?? 0) - 1;
      if (remaining <= 0) {
        directoryFileCounts.delete(directory);
        directoryCount -= 1;
      } else {
        directoryFileCounts.set(directory, remaining);
      }
    }
    totalNodes = 1 + directoryCount + keptFiles;
  }

  return {
    files: sorted.filter((file) => !dropped.has(file.path)),
    omittedNodes: initialNodes - totalNodes,
  };
}

export interface WeightedEdge {
  readonly key: string;
  readonly weight: number;
}

export interface EdgeSelection<T extends WeightedEdge> {
  readonly kept: readonly T[];
  readonly omitted: number;
}

/**
 * Keep the heaviest edges up to `limit`; ties keep the lexicographically
 * smallest keys. The survivors are returned in key order so insertion stays
 * deterministic. Select before the edges enter the graph, never afterwards.
 */
export function selectHeaviestEdges<T extends WeightedEdge>(
  edges: readonly T[],
  limit: number,
): EdgeSelection<T> {
  const bounded = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;

  if (edges.length <= bounded) {
    return {
      kept: [...edges].sort((a, b) => compareStrings(a.key, b.key)),
      omitted: 0,
    };
  }

  const ranked = [...edges].sort((a, b) => b.weight - a.weight || compareStrings(a.key, b.key));
  const kept = ranked.slice(0, bounded).sort((a, b) => compareStrings(a.key, b.key));

  return { kept, omitted: edges.length - kept.length };
}
