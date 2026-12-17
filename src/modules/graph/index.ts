/**
 * Public entrypoint for the Graph UI module: pure snapshot parsing, filters,
 * ring coordinates, blast-radius path tracing, file tree, insights, and
 * `FocusGraph` resolution, plus the ephemeral UI store.
 *
 * The Sigma renderer lives in the sibling entrypoint `sigma-graph.tsx`:
 * importing `sigma` at module scope crashes non-DOM runtimes, so pure unit
 * tests must never pull it in through this file.
 */
export {
  ALL_EDGE_TYPES,
  ALL_NODE_KINDS,
  assignCommunityRingCoordinates,
  buildDisplayGraph,
  type CameraTarget,
  COMMUNITY_COLORS,
  COMMUNITY_COLORS_BY_THEME,
  communityColor,
  DEFAULT_EDGE_TYPES,
  DEFAULT_NODE_KINDS,
  defaultGraphFilter,
  edgeBaseColor,
  edgeBaseSize,
  edgesByKey,
  fadedColor,
  framedCameraTarget,
  type GraphEdgeType,
  type GraphFilter,
  type GraphNodeKind,
  type GraphTheme,
  type HighlightSets,
  type HighlightState,
  highlightSets,
  isEdgeVisible,
  isNodeVisible,
  isPristineCameraState,
  minNodeSizeForScale,
  neighborsOf,
  nodeColor,
  nodeSize,
  nodesByKey,
  type ParsedGraph,
  parseGraphBody,
  type RingCoordinate,
  type SigmaEdgeAttrs,
  type SigmaNodeAttrs,
  UNCLUSTERED_COLOR,
  visibleNodes,
} from './data';
export {
  blastRadiusHops,
  blastRadiusIds,
  compareHubNodes,
  containedFileIds,
  type FocusGraphDirection,
  type FocusGraphOptions,
  type FocusGraphResult,
  hubDegree,
  resolveFocusGraph,
} from './focus';
export {
  type CommunityAreaStat,
  computeGraphInsights,
  type GraphInsights,
} from './insights';
export {
  dependentsFocus,
  focusCommunityAction,
  type InspectorConnection,
  type InspectorFocusResult,
  type InspectorMetrics,
  type InspectorPackage,
  inspectNode,
  type NodeInspection,
  traceBlastRadiusFocus,
} from './inspector';
export {
  buildGraphFilter,
  COMPLEXITY_COLOR_STOPS,
  COMPLEXITY_MISSING_COLORS,
  type ComplexityRange,
  complexityColor,
  complexityRange,
  complexityScoreOf,
  complexitySize,
  DEFAULT_OVERLAY,
  type FileClassChipAction,
  type FileClassChipState,
  fileClassChipState,
  filterFromSearchParams,
  GRAPH_FILE_CLASS_LABELS,
  GRAPH_FILE_CLASSES,
  type GraphColorBy,
  type GraphFileClass,
  type GraphOverlay,
  type GraphSizeBy,
  isGraphFileClass,
  normalizedComplexity,
  overlayFromSearchParams,
  overlayNodeColor,
  overlayNodeSize,
  parseColorBy,
  parseFileClassesParam,
  parseNodeKindsParam,
  parseSizeBy,
  searchGraphNodes,
  serializeFileClassesParam,
  serializeNodeKindsParam,
  toggleFileClass,
  toggleNodeKind,
  WORKSPACE_NODE_KINDS,
} from './overlay';
export {
  type SelectionUrlSync,
  selectionHydrationKey,
  selectionUrlSync,
} from './selection-sync';
export {
  resolveSheetDragDetent,
  resolveSheetFlickDetent,
  type SheetDetent,
} from './sheet-drag';
export { type GraphUiState, useGraphUiStore } from './store';
export {
  type BlastRadiusAnalysis,
  computeBlastRadius,
  DIRECTIONAL_COLORS,
  type GraphScope,
  type ImpactLayoutMode,
  traceShortestPaths,
} from './trace';
export {
  ancestorFolderPaths,
  buildFileTree,
  countAffectedByFolder,
  type FileTreeModel,
  filterFileTree,
  flattenFileTree,
} from './tree';
