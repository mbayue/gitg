import type { FileMetrics } from '../../parser/index';
import type { GraphCapTracker } from './caps';
import type { Graph, GraphBuildInput } from './types';

/**
 * Mutable state threaded through the ordered build phases. Later graph tickets
 * add fields (import edges, communities) here and read them from their phase.
 */
export interface GraphBuildContext {
  readonly input: GraphBuildInput;
  readonly graph: Graph;
  readonly caps: GraphCapTracker;
  /** Node key of the single `repo` node. */
  repoKey: string;
  /** Kept file paths, sorted. */
  filePaths: string[];
  /** Directory paths that became folder nodes, sorted. */
  directoryPaths: string[];
  /** Deterministic `FileMetrics` keyed by path. */
  metricsByPath: Map<string, FileMetrics>;
  /** Canonical serialized graph, filled by the final phase. */
  serialized: string;
}

export type GraphBuildPhase = (context: GraphBuildContext) => void;
