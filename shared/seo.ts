/** Shared SEO defaults and description formatting for server HTML injection and client routes. */

export const DEFAULT_SITE_ORIGIN = 'https://gitg.xyz';
export const DEFAULT_SEO_TITLE = 'gitg: repository intelligence';
export const DEFAULT_SEO_DESCRIPTION =
  'Explore any GitHub repository as an interactive WebGL dependency graph with blast-radius traces and fact-grounded answers.';

export function normalizeSiteOrigin(origin?: string): string {
  return (origin ?? DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
}

export function defaultRepositorySeoDescription(fullName: string): string {
  return `Explore ${fullName}'s dependency graph, packages, and blast-radius traces on gitg.`;
}

export function normalizeSeoDescription(
  raw: string | null | undefined,
  fallback: string = DEFAULT_SEO_DESCRIPTION,
): string {
  const cleaned = raw?.replace(/\s+/g, ' ').trim() ?? '';
  if (cleaned.length === 0) return fallback;
  if (cleaned.length <= 160) return cleaned;
  return `${cleaned.slice(0, 159).trimEnd()}…`;
}
