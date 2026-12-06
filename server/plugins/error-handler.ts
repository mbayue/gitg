import {
  ApiProblemError,
  extractValidationErrors,
  type ProblemDetails,
  type ProblemError,
  problemResponse,
  statusTitle,
} from '@server/lib/http/problem';
import { getRequestContext } from '@server/lib/http/request-context';
import { resolveRequestId } from '@server/lib/http/request-id';
import { serializeErrorForLog } from '@server/lib/logger';
import { Elysia } from 'elysia';

interface ErrorShape {
  readonly status: number;
  readonly detail: string;
  readonly title?: string;
  readonly type?: string;
  readonly errors?: readonly ProblemError[];
  readonly headers?: Readonly<Record<string, string>>;
}

const UNEXPECTED_DETAIL = 'An unexpected error occurred while processing the request.';

function mapError(code: string | number, error: unknown): ErrorShape {
  if (error instanceof ApiProblemError) {
    return {
      status: error.status,
      detail: error.detail,
      title: error.title,
      type: error.type,
      errors: error.errors,
      headers: error.headers,
    };
  }

  switch (code) {
    case 'NOT_FOUND':
      return { status: 404, detail: 'The requested route does not exist.' };
    case 'VALIDATION':
      return {
        status: 400,
        detail: 'Request validation failed.',
        errors: extractValidationErrors(error),
      };
    case 'PARSE':
      return { status: 400, detail: 'The request body could not be parsed.' };
    default:
      return { status: 500, detail: UNEXPECTED_DETAIL };
  }
}

/**
 * Converts every thrown or framework-reported error into an RFC 9457
 * `application/problem+json` response. Unexpected errors never echo their
 * message; diagnostics are logged server-side by the request logger.
 */
export function errorHandler() {
  return new Elysia({ name: 'error-handler' }).onError(
    { as: 'global' },
    ({ code, error, request, set }) => {
      const context = getRequestContext(set);
      const requestId =
        context?.requestId ??
        resolveRequestId(
          typeof set.headers['x-request-id'] === 'string' ? set.headers['x-request-id'] : undefined,
        );
      const shape = mapError(code, error);
      const path = new URL(request.url).pathname;

      if (shape.status >= 500 && context) {
        context.diagnostic = serializeErrorForLog(error);
      }

      const problem: ProblemDetails = {
        type: shape.type ?? 'about:blank',
        title: shape.title ?? statusTitle(shape.status),
        status: shape.status,
        detail: shape.detail,
        instance: path,
        requestId,
        ...(shape.errors && shape.errors.length > 0 ? { errors: shape.errors } : {}),
      };

      return problemResponse(problem, shape.headers);
    },
  );
}
