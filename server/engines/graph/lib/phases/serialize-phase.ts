import type { GraphBuildContext } from '../context';

/**
 * Phase 5 — serialize. `export()` walks graphology's insertion-ordered maps,
 * so the tree phase's sorted insertion makes this byte-identical for identical
 * input.
 */
export function serializePhase(context: GraphBuildContext): void {
  context.serialized = JSON.stringify(context.graph.export());
}
