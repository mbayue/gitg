import type { problemDetailsSchema } from '@server/lib/http/problem';
import type {
  AnalysisPayload,
  AnalysisResponseBody,
  AnalyzeAcceptedBody,
  AnalyzeAcceptedPayload,
  RepositoryListBody,
} from '@server/modules/analyses';
import type { z } from 'zod';
import type {
  AnalysisResponse,
  AnalyzeAcceptedResponse,
  ProblemDetails,
  RepositoryListResponse,
} from './contracts';

/**
 * Compile-time proof that the client contracts match the server's Zod schemas.
 *
 * `Exact` is bidirectional: if the server adds, removes, or narrows a field
 * the client has not followed, the corresponding `expect…` const fails to
 * compile and `bun run typecheck` fails with it. Nothing here runs.
 */

type Exact<Client, Server> = [Client] extends [Server]
  ? [Server] extends [Client]
    ? true
    : false
  : false;

const expectAnalysis: Exact<AnalysisResponse, AnalysisResponseBody> = true;
const expectAnalysisPayload: Exact<AnalysisResponse['data'], AnalysisPayload> = true;
const expectAccepted: Exact<AnalyzeAcceptedResponse, AnalyzeAcceptedBody> = true;
const expectAcceptedPayload: Exact<AnalyzeAcceptedResponse['data'], AnalyzeAcceptedPayload> = true;
const expectRepositoryList: Exact<RepositoryListResponse, RepositoryListBody> = true;
const expectProblem: Exact<ProblemDetails, z.infer<typeof problemDetailsSchema>> = true;

export {
  expectAccepted,
  expectAcceptedPayload,
  expectAnalysis,
  expectAnalysisPayload,
  expectProblem,
  expectRepositoryList,
};
