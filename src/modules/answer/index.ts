/**
 * Public entrypoint for the Answer UI module: the component library the browser
 * renders and the spec generator reads, plus the stored-analysis provider every
 * component uses.
 */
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
  truncationNotice,
  useAnswerFacts,
} from './facts';
export { answerLibrary, answerPromptOptions } from './library';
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
  packageQuestion,
  type SharedDependency,
  sharedDependencies,
} from './tables';
