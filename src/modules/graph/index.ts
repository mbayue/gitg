/**
 * Public entrypoint for the Graph UI module: pure snapshot parsing, file
 * classes, `Blast radius` and its routes, the file tree, insights, and
 * `FocusGraph` resolution. What draws a graph is `@/modules/bloom`.
 */
export { nodesByKey, type ParsedGraph, parseGraphBody } from './data';
export {
  blastRadiusHops,
  blastRadiusIds,
  communityName,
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
  complexityScoreOf,
  formatFileClassLabel,
  GRAPH_FILE_CLASS_LABELS,
  GRAPH_FILE_CLASSES,
  type GraphFileClass,
  isGraphFileClass,
  parseFileClassesParam,
} from './overlay';
export {
  type BlastRadiusAnalysis,
  buildReverseImportIndex,
  computeBlastRadius,
  traceShortestPaths,
} from './trace';
export {
  ancestorFolderPaths,
  buildFileTree,
  type FileTreeFolder,
  type FileTreeModel,
  type FlatTreeRow,
  filterFileTree,
  flattenFileTree,
} from './tree';
