/**
 * Public entrypoint for the graph engine (ADR-0001): import only from this
 * file. Pure and isomorphic: no Bun, Node, Elysia, Drizzle, `pg`, React, or AI
 * SDK imports, so the browser explorer can reuse it.
 */

export { blastRadius } from './lib/blast-radius';
export { buildGraph, serializeGraph } from './lib/builder';
export { MAX_GRAPH_EDGES, MAX_GRAPH_NODES } from './lib/caps';
export type {
  BlastRadiusOptions,
  Graph,
  GraphBuildInput,
  GraphBuildResult,
  GraphDiagnostic,
  GraphDiagnosticCode,
  GraphEdgeAttributes,
  GraphEdgeType,
  GraphEngineInputFile,
  GraphFileClass,
  GraphLimits,
  GraphNodeAttributes,
  GraphNodeKind,
  GraphPackageDescriptor,
  GraphRepositoryIdentity,
} from './lib/types';
export { GRAPH_FILE_CLASSES } from './lib/types';
