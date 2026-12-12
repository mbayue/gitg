import type { z } from 'zod';
import type { repositoryListResponseSchema } from './repository-schemas';
import type { analysisResponseSchema, analyzeAcceptedSchema, worldResponseSchema } from './schemas';

/**
 * Wire types derived from the route response schemas, exported through the
 * module entry point so the frontend can type its client against the server's
 * own contract without importing route implementations.
 */
export type AnalysisPayload = z.infer<typeof analysisResponseSchema>['data'];
export type AnalyzeAcceptedPayload = z.infer<typeof analyzeAcceptedSchema>['data'];
export type AnalysisResponseBody = z.infer<typeof analysisResponseSchema>;
export type AnalyzeAcceptedBody = z.infer<typeof analyzeAcceptedSchema>;
export type RepositoryListBody = z.infer<typeof repositoryListResponseSchema>;
export type RepositoryListPayload = RepositoryListBody['data'];
export type WorldPayload = z.infer<typeof worldResponseSchema>['data'];
export type WorldResponseBody = z.infer<typeof worldResponseSchema>;
