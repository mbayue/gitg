/**
 * Public entrypoint for the analyses `Module` (ADR-0001): import only from this
 * file. The module owns analysis routes, the analysis service, its Drizzle
 * tables, the pg-boss queue and inline consumer, the compute worker thread, the
 * production wasm loader, and token encryption.
 */

export { createAnalyzeQuotaGate } from './lib/analyze-quota';
export {
  ComputeError,
  ComputePool,
  type ComputePoolOptions,
} from './lib/compute-pool';
export type { ComputeJobInput } from './lib/compute-protocol';
export { reportStage } from './lib/events';
export { ANALYZER_VERSION, type AnalysisGraphFacts, type AnalysisView } from './lib/model';
export { analysisNotFound } from './lib/problems';
export { registerAnalysisRoutes } from './lib/routes';
export type {
  AnalysisFileBody,
  AnalysisPayload,
  AnalysisResponseBody,
  AnalyzeAcceptedBody,
  AnalyzeAcceptedPayload,
  GraphBody,
  RepositoryDetailBody,
  RepositoryDetailPayload,
  RepositoryListBody,
  RepositoryListPayload,
} from './lib/routes/contracts';
export { graphResponseSchema } from './lib/routes/schemas';
export { PUBLIC_SCOPE } from './lib/scope';
export {
  type AnalysisService,
  type AnalysisServiceOptions,
  createAnalysisService,
  type PublicRepositorySeo,
  type SitemapRepositoryEntry,
} from './lib/service';
export { decryptToken, encryptToken } from './lib/token-crypto';
export { loadProductionParserInput } from './lib/wasm-loader';
