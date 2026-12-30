import type { z } from 'zod';
import type {
  repositoryDetailResponseSchema,
  repositoryListResponseSchema,
} from './repository-schemas';
import type {
  analysisFileResponseSchema,
  analysisResponseSchema,
  analyzeAcceptedSchema,
  graphResponseSchema,
} from './schemas';

/**
 * Wire types derived from the route response schemas, exported through the
 * module entry point so the frontend can type its client against the server's
 * own contract without importing route implementations.
 */
export type AnalysisPayload = z.infer<typeof analysisResponseSchema>['data'];
export type AnalyzeAcceptedPayload = z.infer<typeof analyzeAcceptedSchema>['data'];
export type AnalysisResponseBody = z.infer<typeof analysisResponseSchema>;
export type AnalyzeAcceptedBody = z.infer<typeof analyzeAcceptedSchema>;
export type RepositoryDetailBody = z.infer<typeof repositoryDetailResponseSchema>;
export type RepositoryDetailPayload = RepositoryDetailBody['data'];
export type RepositoryListBody = z.infer<typeof repositoryListResponseSchema>;
export type RepositoryListPayload = RepositoryListBody['data'];
export type AnalysisFileBody = z.infer<typeof analysisFileResponseSchema>;
export type GraphBody = z.infer<typeof graphResponseSchema>;
