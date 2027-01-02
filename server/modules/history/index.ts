/**
 * Public entrypoint for the history `Module` (ADR-0001): which files the commits of
 * the last 90 days changed, and who made them.
 */

export { historyRoutes, type RepositoryHistoryBody } from './lib/history-route';
export {
  createHistoryService,
  type HistoryService,
  type HistoryServiceOptions,
  type RepositoryHistory,
  type RepositoryHistoryQuery,
} from './lib/service';
