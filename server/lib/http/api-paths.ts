/** Path prefixes owned by the backend API and OpenAPI viewer. */
export const API_PATH_PREFIXES = ['/api', '/openapi'] as const;

export function isApiPath(pathname: string): boolean {
  return API_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
