import { MultiDirectedGraph } from 'graphology';
import { GraphCapTracker } from './caps';
import type { GraphBuildContext } from './context';
import { GRAPH_BUILD_PHASES } from './phases';
import type {
  Graph,
  GraphBuildInput,
  GraphBuildResult,
  GraphEdgeAttributes,
  GraphNodeAttributes,
} from './types';

/**
 * Projects a snapshot file list plus a `ParsedSnapshot` into the deterministic
 * `Graph`. The build runs the registered phases in order; the final phase
 * serializes once, so callers can hand the string to a database or a worker
 * without touching graphology.
 */
export function buildGraph(input: GraphBuildInput): GraphBuildResult {
  const graph: Graph = new MultiDirectedGraph<GraphNodeAttributes, GraphEdgeAttributes>({
    allowSelfLoops: false,
  });

  const context: GraphBuildContext = {
    input,
    graph,
    caps: new GraphCapTracker(input.limits),
    repoKey: '',
    filePaths: [],
    directoryPaths: [],
    packages: [],
    packagesByDirectory: new Map(),
    repoPackages: [],
    packageDirectories: new Set(),
    dependsOnEdges: [],
    metricsByPath: new Map(),
    communityCount: 0,
    serialized: '',
  };

  for (const phase of GRAPH_BUILD_PHASES) phase(context);

  return {
    graph,
    serialized: context.serialized,
    communityCount: context.communityCount,
    truncated: context.caps.truncated,
    omittedNodes: context.caps.omittedNodes,
    omittedEdges: context.caps.omittedEdges,
    diagnostics: context.caps.diagnostics,
  };
}

/** The canonical serialization produced during the build. */
export function serializeGraph(result: GraphBuildResult): string {
  return result.serialized;
}
