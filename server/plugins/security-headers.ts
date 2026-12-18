import { Elysia } from 'elysia';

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
    if (
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/openapi' ||
      pathname.startsWith('/openapi/')
    ) {
      set.headers['x-robots-tag'] = 'noindex, nofollow';
    }
  });
}
