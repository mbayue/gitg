import { Elysia } from 'elysia';
import { isApiPath } from '../lib/http/api-paths';

/**
 * Baseline hardening applied in `onRequest` so the headers are present on
 * successful, error, and CORS preflight responses alike.
 */
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
} as const;

export function securityHeaders() {
  return new Elysia({ name: 'security-headers' }).onRequest(({ request, set }) => {
    Object.assign(set.headers, SECURITY_HEADERS);
    const { pathname } = new URL(request.url);
    if (isApiPath(pathname)) {
      set.headers['x-robots-tag'] = 'noindex, nofollow';
    }
  });
}
