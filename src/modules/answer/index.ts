/**
 * Public entrypoint for the Answer UI module: the component library the browser
 * renders and the spec generator reads, plus the stored-analysis provider every
 * component uses.
 */

export {
  type FocusGraphDirection,
  GRAPH_ANSWER_COMPONENT_NAMES,
  type GraphAnswerComponentName,
  type GraphFocusRequest,
} from './extensions';
export {
  type AnswerFacts,
  AnswerFactsProvider,
  DEFAULT_ROW_LIMIT,
  limitRows,
  MAX_ROW_LIMIT,
  type RowWindow,
  STAT_METRICS,
  type StatMetric,
  statLabel,
  statValue,
  type TableRowRequest,
  truncationNotice,
  useAnswerFacts,
} from './facts';
export type {
  WorldBridge,
  WorldDiagnosticCount,
  WorldIsland,
  WorldSubfolder,
  WorldView,
} from './islands';
export {
  answerLibrary,
  answerPromptOptions,
  BridgeTable,
  Focus,
  Haze,
  IslandTable,
} from './library';
export {
  type AskedQuestion,
  findIsland,
  islandQuestionKind,
  needsIsland,
  QUESTION_KINDS,
  type QuestionKind,
  type QuestionRequest,
  type QuestionTemplate,
  questionFor,
  questionTemplateSchema,
  resolveQuestions,
  type WorldLevel,
} from './question-template';
export {
  type DependencyFilter,
  type DependencyTableProps,
  dependencyNameMatches,
  dependencyQuestion,
  filterDependencies,
  filterPackages,
  normalizeDependencyName,
  type PackageFilter,
  type PackageTableProps,
  packageLabel,
  packageNameQuestion,
  packageQuestion,
  type SharedDependency,
  sharedDependencies,
} from './tables';
export { BridgeTableView, IslandTableView } from './world-parts';
