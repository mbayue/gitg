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
export {
  FILTER_FIELDS,
  type FilterField,
  type FilterOption,
  filterOptions,
  matchFilterOption,
} from './filter';
export { type AnswerGarden, type AnswerRow, type AnswerRowList, communityName } from './garden';
export {
  type BlastRadiusResult,
  type BlastRadiusRow,
  type BlastRadiusSeed,
  type CommunityRow,
  FILE_KINDS,
  type FileKind,
  type FileKindRow,
  findGraphNode,
  type HubFileRow,
  hubNode,
  type ImporterResult,
  type ImporterRow,
  normalizeFileClass,
  selectBlastRadiusRows,
  selectCommunityRows,
  selectFileKindBreakdown,
  selectHubFiles,
  selectImporterRows,
} from './graph-facts';
export {
  buildFocusDirection,
  communityLabel,
  type FocusGraphKind,
  type FocusGraphViewProps,
  focusBlastRow,
  focusCommunityRow,
  focusFileKindRow,
  focusHubRow,
  focusImporterRow,
  ImportersTableView,
  NO_MATCHING_NODES,
  openBlastView,
} from './graph-parts';
export { answerProgram, programForKind } from './instant-programs';
export {
  answerLibrary,
  answerPromptOptions,
  BlastRadiusTable,
  CommunityTable,
  checkAnswer,
  FileKindBreakdown,
  FilterBy,
  FocusGraph,
  HubFilesTable,
  ImportersTable,
} from './library';
export {
  formatDependencyKind,
  formatDiagnosticTitle,
} from './parts';
export {
  type AskedQuestion,
  FILE_STARTER_KINDS,
  needsTarget,
  QUESTION_KINDS,
  type QuestionKind,
  type QuestionRequest,
  type QuestionTemplate,
  questionFor,
  questionKey,
  questionTemplateSchema,
  REPOSITORY_STARTER_KINDS,
  resolveQuestions,
  type SuggestedQuestions,
  suggestedQuestions,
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
