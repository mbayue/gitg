import type { SerializedError } from '@server/lib/logger';
import type { Logger } from 'pino';

export interface RequestContext {
  readonly requestId: string;
  readonly logger: Logger;
  readonly startedAt: number;
  logged: boolean;
  diagnostic?: SerializedError;
}

const REQUEST_CONTEXT = Symbol('gitg.requestContext');

/**
 * Elysia shares the `set` bag across the whole request lifecycle, so it is the
 * natural place to attach per-request state without relying on module globals.
 */
export function setRequestContext(set: object, context: RequestContext): void {
  (set as unknown as Record<symbol, unknown>)[REQUEST_CONTEXT] = context;
}

export function getRequestContext(set: object): RequestContext | undefined {
  return (set as unknown as Record<symbol, unknown>)[REQUEST_CONTEXT] as RequestContext | undefined;
}

export function createRequestContext(logger: Logger, requestId: string): RequestContext {
  return {
    requestId,
    logger: logger.child({ requestId }),
    startedAt: performance.now(),
    logged: false,
  };
}
