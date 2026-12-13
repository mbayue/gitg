/**
 * Public entrypoint for the Graph UI module: pure snapshot parsing, filters,
 * ring coordinates and `FocusGraph` resolution, plus the ephemeral UI store.
 *
 * The Sigma renderer lives in the sibling entrypoint `sigma-graph.tsx`:
 * importing `sigma` at module scope crashes non-DOM runtimes, so pure unit
 * tests must never pull it in through this file.
 */
export {
  ALL_EDGE_TYPES,
  ALL_NODE_KINDS,
  assignCommunityRingCoordinates,
  COMMUNITY_COLORS,
  communityColor,
  DEFAULT_EDGE_TYPES,
  DEFAULT_NODE_KINDS,
  defaultGraphFilter,
  type GraphEdgeType,
  type GraphFilter,
  type GraphNodeKind,
  isEdgeVisible,
  isNodeVisible,
  neighborsOf,
  nodeColor,
  nodeSize,
  nodesByKey,
  type ParsedGraph,
  parseGraphBody,
  type RingCoordinate,
  UNCLUSTERED_COLOR,
  visibleNodes,
} from './data';
export {
  blastRadiusIds,
  type FocusGraphDirection,
  type FocusGraphOptions,
  type FocusGraphResult,
  resolveFocusGraph,
} from './focus';
export { type GraphUiState, useGraphUiStore } from './store';
