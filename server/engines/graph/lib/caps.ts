import { collectDirectories, compareStrings } from './paths';
import type {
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

/**
 * The one place a graph build records a cap: it accumulates omitted counts,
 * flips `truncated`, and records each diagnostic code once. Later graph tickets
 * reuse it for import edges and any other bounded collection.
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

  #mark(code: GraphDiagnosticCode): void {
    this.truncated = true;
    if (this.#reported.has(code)) return;
    this.#reported.add(code);
    this.diagnostics.push({ path: null, code, message: MESSAGES[code] });
  }
}

const FILE_CLASS_PRIORITY: Record<GraphFileClass, number> = {
  entry: 0,
  source: 0,
  test: 1,
  config: 1,
  doc: 2,
  asset: 3,
  other: 4,
};

/** Positive when `a` should be dropped before `b`: worst class first, then largest path. */
function compareDropOrder(a: GraphEngineInputFile, b: GraphEngineInputFile): number {
  const byPriority = FILE_CLASS_PRIORITY[a.fileClass] - FILE_CLASS_PRIORITY[b.fileClass];
  if (byPriority !== 0) return byPriority;
  return compareStrings(a.path, b.path);
}

export interface NodeCapResult {
  readonly files: readonly GraphEngineInputFile[];
  readonly omittedNodes: number;
}

/**
 * Apply the node cap while collecting: drop the lowest-priority files (then the
 * lexicographically greatest path) until the repo, folder and file nodes fit.
 * Folders emptied by the drop disappear with their files.
 */
export function applyNodeCap(
  files: readonly GraphEngineInputFile[],
  maxNodes: number,
): NodeCapResult {
  const totalNodes = 1 + collectDirectories(files.map((file) => file.path)).length + files.length;
  if (totalNodes <= maxNodes || files.length === 0) {
    return { files, omittedNodes: 0 };
  }

  const kept = [...files].sort((a, b) => compareStrings(a.path, b.path));
  while (kept.length > 0) {
    const directoryCount = collectDirectories(kept.map((file) => file.path)).length;
    if (1 + directoryCount + kept.length <= maxNodes) break;

    let worstIndex = 0;
    for (let index = 1; index < kept.length; index += 1) {
      const candidate = kept[index];
      const worst = kept[worstIndex];
      if (
        candidate !== undefined &&
        worst !== undefined &&
        compareDropOrder(candidate, worst) > 0
      ) {
        worstIndex = index;
      }
    }
    kept.splice(worstIndex, 1);
  }

  const finalDirectories = collectDirectories(kept.map((file) => file.path)).length;
  return {
    files: kept.sort((a, b) => compareStrings(a.path, b.path)),
    omittedNodes: totalNodes - (1 + finalDirectories + kept.length),
  };
}
