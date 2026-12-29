/**
 * Public entrypoint for the Ask `Module` (ADR-0001). The module owns the ask
 * service, its prompt and digest, the cache and quotas, the provider error
 * mapping, and the ask route. It imports no browser code.
 */

export { checkAnswerProgram } from './lib/answer-check';
export {
  ASK_CACHE_TTL_MS,
  type AskCache,
  type AskCacheOptions,
  createMemoryAskCache,
} from './lib/cache';
export { type AnalysisDigest, buildDigest, type GraphDigestFacts } from './lib/digest';
export {
  type AskDailyCap,
  type AskQuotaGate,
  createAskQuotaGate,
  createDailyCap,
} from './lib/limits';
export {
  ASK_RATE_LIMITED_TYPE,
  ASK_UNAVAILABLE_TYPE,
  ASK_UPSTREAM_FAILURE_TYPE,
  askRateLimited,
  askUnavailable,
  askUpstreamFailure,
} from './lib/problems';
export { askSystemPrompt, askUserMessage } from './lib/prompt';
export { providerProblem } from './lib/provider-errors';
export { type AskPrevious, askPreviousSchema } from './lib/question';
export { registerAskRoutes } from './lib/routes';
export {
  ASK_MAX_OUTPUT_TOKENS,
  ASK_MODEL_ID,
  ASK_REQUEST_TIMEOUT_MS,
  type AskRequest,
  type AskService,
  type AskServiceOptions,
  createAskService,
} from './lib/service';
