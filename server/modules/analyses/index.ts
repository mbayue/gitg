/**
 * Public entrypoint for the analyses `Module` (ADR-0001): import only from this
 * file. The module owns analysis routes, the analysis service, its Drizzle
 * tables, the pg-boss queue and inline consumer, the compute worker thread, the
 * production wasm loader, and token encryption.
 */

export { type AnalyzeQuotaGate, createAnalyzeQuotaGate } from './lib/analyze-quota';
export type {
  AnalysisEventChunk,
  AnalysisEventsQuery,
  AnalysisStreamEvent,
} from './lib/event-stream';
export { ANALYSIS_EVENTS_CHANNEL } from './lib/events';
export {
  ANALYSIS_QUEUE,
  ANALYZER_VERSION,
  type AnalysisGraphView,
  type AnalysisJobData,
  type AnalysisRepositoryView,
  type AnalysisStage,
  type AnalysisView,
  STAGE_PROGRESS,
} from './lib/model';
export { type AnalysisQueueSettings, DEFAULT_QUEUE_SETTINGS } from './lib/queue';
export type {
  RepositoryAnalysisSummary,
  RepositoryDetailView,
  RepositoryListItem,
  RepositoryListResult,
  RepositoryMetadataView,
} from './lib/repository-model';
export { type AnalysisRoutesOptions, registerAnalysisRoutes } from './lib/routes';
export {
  canReadAnalysis,
  PUBLIC_SCOPE,
  resolveAnalysisScope,
} from './lib/scope';
export {
  type AnalysisCancelQuery,
  type AnalysisGraphQuery,
  type AnalysisReadQuery,
  type AnalysisService,
  type AnalysisServiceOptions,
  type CancelAnalysisResult,
  type CleanupResult,
  createAnalysisService,
  type RepositoryDetailQuery,
  type RepositoryListQuery,
  type RequestAnalysisInput,
  type RequestAnalysisResult,
} from './lib/service';
export { decryptToken, encryptToken } from './lib/token-crypto';
export { loadProductionParserInput, type ParserWasmSource } from './lib/wasm-loader';
