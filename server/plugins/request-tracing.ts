import {
  createRequestContext,
  getRequestContext,
  setRequestContext,
} from '@server/lib/http/request-context';
import { REQUEST_ID_HEADER, resolveRequestId } from '@server/lib/http/request-id';
import { Elysia, StatusMap } from 'elysia';
import type { Logger } from 'pino';

export interface RequestTracingOptions {
  readonly logger: Logger;
}

const NAMED_STATUS: Record<string, number> = StatusMap;

/**
 * Elysia accepts named statuses (`set.status = 'Accepted'`) alongside numeric
 * ones. Resolve both to the numeric code so completion logs and their severity
 * match the real response instead of defaulting every string to `200`.
 */
function resolveResponseStatus(responseValue: unknown, setStatus: unknown): number {
  if (responseValue instanceof Response) {
    return responseValue.status;
  }

  if (typeof setStatus === 'number' && Number.isInteger(setStatus)) {
    return setStatus;
  }

  if (typeof setStatus === 'string') {
    const named = NAMED_STATUS[setStatus];
    if (typeof named === 'number') return named;

    const numeric = Number(setStatus);
    if (Number.isInteger(numeric) && numeric >= 100 && numeric <= 599) return numeric;
  }

  return 200;
}

/**
 * Request id propagation plus scoped completion logging.
 *
 * `onRequest` runs before routing, validation, and the CORS plugin, so the
 * `x-request-id` header is present on success, error, and preflight responses
 * alike. `mapResponse` runs after Elysia has resolved the final response
 * (including RFC 9457 error responses), which gives one completion log entry
 * per request with the real status code.
 */
export function requestTracing(options: RequestTracingOptions) {
  return new Elysia({ name: 'request-tracing' })
    .onRequest(({ request, set }) => {
      const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER));
      setRequestContext(set, createRequestContext(options.logger, requestId));
      set.headers[REQUEST_ID_HEADER] = requestId;
    })
    .derive({ as: 'global' }, ({ set }) => {
      const context = getRequestContext(set);

      return {
        requestId: context?.requestId ?? '',
        log: context?.logger ?? options.logger,
      };
    })
    .mapResponse({ as: 'global' }, ({ request, set, responseValue }) => {
      const context = getRequestContext(set);
      if (!context || context.logged) return;

      context.logged = true;
      const status = resolveResponseStatus(responseValue, set.status);
      const completion = {
        method: request.method,
        path: new URL(request.url).pathname,
        status,
        durationMs: Math.max(0, Math.round(performance.now() - context.startedAt)),
      };

      if (context.diagnostic) {
        context.logger.error({ ...completion, error: context.diagnostic }, 'request failed');
      } else if (status >= 500) {
        context.logger.error(completion, 'request failed');
      } else if (status >= 400) {
        context.logger.warn(completion, 'request completed');
      } else {
        context.logger.info(completion, 'request completed');
      }
    });
}
