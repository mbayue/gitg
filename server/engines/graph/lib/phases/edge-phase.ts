import type { GraphBuildContext } from '../context';

/**
 * Phase 2 — typed graph edges beyond containment. The M4 root slice only has
 * `contains` edges from the tree phase; later tickets add `imports` and
 * `depends_on` in their own phase files and register them in
 * `GRAPH_BUILD_PHASES`. `maxEdges` is applied by those phases through
 * `context.caps`.
 */
export function buildEdgePhase(_context: GraphBuildContext): void {
  // Intentionally empty in the root slice.
}
