export const REQUEST_ID_HEADER = 'x-request-id';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * A caller-supplied request id is only trusted when it is non-empty, bounded,
 * and header-safe, so it cannot inject log lines or response headers.
 */
export function isValidRequestId(value: string | null | undefined): boolean {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value);
}

export function resolveRequestId(value: string | null | undefined): string {
  return typeof value === 'string' && isValidRequestId(value) ? value : crypto.randomUUID();
}
