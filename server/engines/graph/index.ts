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
export {
  projectWorld,
  WORLD_MAX_ISLANDS,
  WORLD_SUBFOLDER_LIMIT,
  type WorldBridge,
  type WorldDiagnosticCount,
  type WorldDiagnosticInput,
  type WorldGraphEdge,
  type WorldGraphExport,
  type WorldGraphNode,
  type WorldIsland,
  type WorldIslandKind,
  type WorldLevel,
  type WorldProjectInput,
  type WorldProjection,
  type WorldSubfolder,
} from './lib/world';
