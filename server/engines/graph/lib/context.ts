import type { FileMetrics, Package } from '../../parser/index';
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
  /** Directory paths that became folder or package nodes, sorted. */
  directoryPaths: string[];
  /** Every parsed `Package`, sorted by the parser. */
  packages: readonly Package[];
  /** Packages whose directory became a `package` node, keyed by directory and sorted. */
  packagesByDirectory: Map<string, readonly Package[]>;
  /** Packages declared at the repository root; they are attributes of the `repo` node. */
  repoPackages: readonly Package[];
  /** Directories that hold at least one Package and therefore own a `package` node. */
  packageDirectories: Set<string>;
  /** In-repo `depends_on` edges collected once and shared by the imports and depends-on phases. */
  dependsOnEdges: ReadonlyArray<{
    readonly key: string;
    readonly source: string;
    readonly target: string;
  }>;
  /** Deterministic `FileMetrics` keyed by path. */
  metricsByPath: Map<string, FileMetrics>;
  /** Number of Louvain communities found across the file nodes. */
  communityCount: number;
  /** Canonical serialized graph, filled by the final phase. */
  serialized: string;
}

export type GraphBuildPhase = (context: GraphBuildContext) => void;
