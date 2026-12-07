export const PUBLIC_SCOPE = 'public';

/** `HMAC-SHA256(secret, token)` as lowercase hex, using Bun's built-in hasher. */
function hmacToken(secret: string, token: string): string {
  const hasher = new Bun.CryptoHasher('sha256', secret);
  hasher.update(token);
  return hasher.digest('hex');
}

/** Trims a caller token header to the value used for scope checks, or `null`. */
export function normalizeToken(token: string | undefined): string | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * The one scope-check helper. Public `Repository`s map to the shared `public`
 * scope; private ones map to `HMAC(secret, token)`. Later tickets call this for
 * every read path, so a private analysis is never served to another caller.
 */
export function resolveAnalysisScope(
  repository: { readonly private: boolean },
  callerToken: string | null,
  hmacSecret: string,
): string {
  if (!repository.private) return PUBLIC_SCOPE;
  return hmacToken(hmacSecret, callerToken ?? '');
}

/** Whether a caller may read an analysis produced under `scope`. */
export function canReadAnalysis(
  scope: string,
  repositoryPrivate: boolean,
  callerToken: string | null,
  hmacSecret: string,
): boolean {
  if (!repositoryPrivate) return scope === PUBLIC_SCOPE;
  if (callerToken === null) return false;
  return scope === hmacToken(hmacSecret, callerToken);
}
