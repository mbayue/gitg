import type { GraphBuildContext } from '../context';

/**
 * Phase 4b — record the cap outcome on the graph attributes so a truncated
 * graph carries its omitted counts alongside the serialized nodes and edges.
 */
export function buildCapReportPhase(context: GraphBuildContext): void {
  context.caps.report(context.graph);
}
