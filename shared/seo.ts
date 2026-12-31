/** Shared SEO defaults, normalization, and metadata builders for server HTML and client routes. */

export const DEFAULT_SITE_ORIGIN = 'https://gitg.xyz';
export const DEFAULT_SEO_TITLE = 'gitg: repository intelligence';
export const DEFAULT_SEO_DESCRIPTION =
  'See any GitHub repository in bloom: each file is a petal, each import a thread. Follow dependencies and blast radius, and ask questions answered from the code.';

export interface RepositorySeoInput {
  readonly owner: string;
  readonly repo: string;
  readonly fullName?: string;
  readonly graph?: boolean;
  readonly hasSha?: boolean;
  readonly description?: string | null;
}

export interface RepositorySeoMetadata {
  readonly title: string;
  readonly description: string;
  readonly robots: string;
  readonly canonicalPath: string;
}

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

/** Builds consistent `<head>` SEO metadata for a verified public repository route. */
export function buildRepositorySeo(input: RepositorySeoInput): RepositorySeoMetadata {
  const fullName = input.fullName ?? `${input.owner}/${input.repo}`;
  return {
    title: `${fullName}${input.graph ? ' graph' : ''} — gitg`,
    description: normalizeSeoDescription(
      input.description,
      defaultRepositorySeoDescription(fullName),
    ),
    robots: input.hasSha ? 'noindex, follow' : 'index, follow',
    canonicalPath: `/${encodeURIComponent(input.owner.toLowerCase())}/${encodeURIComponent(input.repo.toLowerCase())}`,
  };
}
