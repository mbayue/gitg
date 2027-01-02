import type { problemDetailsSchema } from '@server/lib/http/problem';
import type {
  AnalysisFileBody,
  AnalysisPayload,
  AnalysisResponseBody,
  AnalyzeAcceptedBody,
  AnalyzeAcceptedPayload,
  GraphBody,
  RepositoryDetailBody,
  RepositoryListBody,
} from '@server/modules/analyses';
import type { RepositoryHistoryBody } from '@server/modules/history';
import type {
  RepositoryChangesBody,
  RepositoryPullBody,
  RepositoryRevisionsBody,
  repositoryFileResponseSchema,
} from '@server/modules/repositories';
import type { z } from 'zod';
import type {
  AnalysisFileResponse,
  AnalysisResponse,
  AnalyzeAcceptedResponse,
  ProblemDetails,
  PullRequest,
  RepositoryChanges,
  RepositoryDetailResponse,
  RepositoryFile,
  RepositoryHistory,
  RepositoryListResponse,
  RevisionList,
  StoredGraphBody,
} from './contracts';

/**
 * Compile-time proof that the client contracts match the server's Zod schemas.
 *
 * `Exact` is bidirectional: if the server adds, removes, or narrows a field
 * the client has not followed, the corresponding `expect…` const fails to
 * compile and `bun run typecheck` fails with it. Nothing here runs.
 */

// Mutual assignability alone lets a server-added optional field pass, because
// `{ a }` and `{ a; b?: X }` assign to each other. Making every field required
// first turns that extra optional field into a mismatch.
type DeepRequired<T> = T extends readonly (infer Item)[]
  ? DeepRequired<Item>[]
  : T extends object
    ? { [Key in keyof T]-?: DeepRequired<T[Key]> }
    : T;

type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type Exact<Client, Server> =
  Mutual<Client, Server> extends true ? Mutual<DeepRequired<Client>, DeepRequired<Server>> : false;
const expectAnalysis: Exact<AnalysisResponse, AnalysisResponseBody> = true;
const expectAnalysisPayload: Exact<AnalysisResponse['data'], AnalysisPayload> = true;
const expectAnalysisFile: Exact<AnalysisFileResponse, AnalysisFileBody> = true;
const expectAccepted: Exact<AnalyzeAcceptedResponse, AnalyzeAcceptedBody> = true;
const expectAcceptedPayload: Exact<AnalyzeAcceptedResponse['data'], AnalyzeAcceptedPayload> = true;
const expectRepositoryDetail: Exact<RepositoryDetailResponse, RepositoryDetailBody> = true;
const expectRepositoryList: Exact<RepositoryListResponse, RepositoryListBody> = true;
const expectRevisions: Exact<RevisionList, RepositoryRevisionsBody['data']> = true;
const expectChanges: Exact<RepositoryChanges, RepositoryChangesBody['data']> = true;
const expectPull: Exact<PullRequest, RepositoryPullBody['data']> = true;
const expectHistory: Exact<RepositoryHistory, RepositoryHistoryBody['data']> = true;
const expectRepositoryFile: Exact<
  RepositoryFile,
  z.infer<typeof repositoryFileResponseSchema>['data']
> = true;
const expectProblem: Exact<ProblemDetails, z.infer<typeof problemDetailsSchema>> = true;
const expectGraphBody: Exact<StoredGraphBody, GraphBody> = true;

export {
  expectAccepted,
  expectAcceptedPayload,
  expectAnalysis,
  expectAnalysisFile,
  expectAnalysisPayload,
  expectChanges,
  expectGraphBody,
  expectHistory,
  expectProblem,
  expectPull,
  expectRepositoryDetail,
  expectRepositoryFile,
  expectRepositoryList,
  expectRevisions,
};
