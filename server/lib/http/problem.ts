import { REQUEST_ID_HEADER } from '@server/lib/http/request-id';
import { z } from 'zod';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export const problemErrorSchema = z.object({
  path: z.string(),
  message: z.string(),
  code: z.string().optional(),
});

export type ProblemError = z.infer<typeof problemErrorSchema>;

/**
 * RFC 9457 Problem Details body. `type` defaults to `about:blank` because the
 * API does not yet publish a problem-type registry. This Zod v4 schema is the
 * single source of truth for both the runtime contract and the OpenAPI
 * `application/problem+json` documentation (ADR-0002).
 */
export const problemDetailsSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string(),
    instance: z.string(),
    requestId: z.string(),
    errors: z.array(problemErrorSchema).optional(),
  })
  .meta({ description: 'RFC 9457 problem details (application/problem+json).' });

export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

export interface ApiProblemErrorOptions {
  readonly type?: string;
  readonly title?: string;
  readonly errors?: ProblemError[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly cause?: unknown;
}

const STATUS_TITLES: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export function statusTitle(status: number): string {
  return STATUS_TITLES[status] ?? (status >= 500 ? 'Server Error' : 'Request Error');
}

/**
 * Throwable API problem. Routes use this to produce a deliberate RFC 9457
 * response (for example a future `503` from the health check) without touching
 * the generic 500 path.
 */
export class ApiProblemError extends Error {
  readonly status: number;
  readonly type: string;
  readonly title: string;
  readonly detail: string;
  readonly errors?: ProblemError[];
  readonly headers?: Readonly<Record<string, string>>;

  constructor(status: number, detail: string, options: ApiProblemErrorOptions = {}) {
    super(detail, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiProblemError';
    this.status = status;
    this.type = options.type ?? 'about:blank';
    // RFC 9457: `about:blank` problem types MUST use the standard HTTP status
    // phrase as their title; a custom title requires a custom `type` URI.
    this.title =
      this.type === 'about:blank' ? statusTitle(status) : (options.title ?? statusTitle(status));
    this.detail = detail;
    this.errors = options.errors;
    this.headers = options.headers;
  }
}

function formatIssuePath(path: unknown): string {
  if (Array.isArray(path)) return path.map((segment) => String(segment)).join('.');
  if (typeof path === 'string') return path;
  return '';
}

/**
 * Elysia's ValidationError exposes Zod v4 issues through `all`. Keep only the
 * client-safe fields; raw parsed values and internal schema metadata stay out.
 */
export function extractValidationErrors(error: unknown): ProblemError[] {
  if (typeof error !== 'object' || error === null) return [];

  const all = (error as { all?: unknown }).all;
  if (!Array.isArray(all)) return [];

  return all.map((issue: unknown): ProblemError => {
    const record =
      typeof issue === 'object' && issue !== null ? (issue as Record<string, unknown>) : {};
    const message =
      typeof record.message === 'string'
        ? record.message
        : typeof record.summary === 'string'
          ? record.summary
          : 'Invalid value';

    return {
      path: formatIssuePath(record.path),
      message,
      ...(typeof record.code === 'string' ? { code: record.code } : {}),
    };
  });
}

export function problemResponse(
  problem: ProblemDetails,
  extraHeaders: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(problem), {
    status: problem.status,
    headers: {
      ...extraHeaders,
      'content-type': PROBLEM_CONTENT_TYPE,
      [REQUEST_ID_HEADER]: problem.requestId,
    },
  });
}
