import type { GraphBuildContext } from '../context';

/**
 * Phase 4 — deterministic Louvain communities. The M4 root slice installs the
 * phase ordering and the seed contract; the ticket that owns communities adds
 * its implementation here or in a sibling phase file registered in
 * `GRAPH_BUILD_PHASES`.
 */
export function buildCommunityPhase(_context: GraphBuildContext): void {
  // Intentionally empty in the root slice.
}
