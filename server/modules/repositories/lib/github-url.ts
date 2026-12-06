import { ownerSchema, repoNameSchema, revisionRefSchema } from './schemas';

export interface ParsedGitHubRepository {
  readonly owner: string;
  readonly repo: string;
  readonly ref?: string;
}

/** `owner/repo` shorthand: exactly two non-empty, whitespace-free segments. */
const SHORTHAND_PATTERN = /^([^/\s]+)\/([^/\s]+)$/;

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);

function stripGitSuffix(repo: string): string {
  return repo.endsWith('.git') ? repo.slice(0, -'.git'.length) : repo;
}

function toResult(owner: string, repo: string, ref?: string): ParsedGitHubRepository | null {
  const ownerResult = ownerSchema.safeParse(owner);
  if (!ownerResult.success) return null;

  const repoResult = repoNameSchema.safeParse(repo);
  if (!repoResult.success) return null;

  const result: { owner: string; repo: string; ref?: string } = {
    owner: ownerResult.data,
    repo: repoResult.data,
  };

  if (ref !== undefined) {
    const refResult = revisionRefSchema.safeParse(ref);
    if (!refResult.success) return null;
    result.ref = refResult.data;
  }

  return result;
}

/**
 * Parse a GitHub repository reference into `{ owner, repo, ref? }`, accepting
 * `owner/repo` shorthand, full `https://github.com/owner/repo` URLs (with an
 * optional `.git` suffix or trailing slash), and `/tree/<ref>` URLs. Returns
 * `null` for anything else, including invalid handles or repository names.
 */
export function parseGitHubUrl(input: string): ParsedGitHubRepository | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;

  const shorthand = SHORTHAND_PATTERN.exec(trimmed);
  if (shorthand) {
    const [, shorthandOwner, shorthandRepo] = shorthand;
    if (shorthandOwner === undefined || shorthandRepo === undefined) return null;
    return toResult(shorthandOwner, stripGitSuffix(shorthandRepo));
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!GITHUB_HOSTS.has(url.hostname.toLowerCase())) return null;

  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  const owner = segments[0];
  const repoPart = segments[1];
  if (owner === undefined || repoPart === undefined) return null;

  const repo = stripGitSuffix(repoPart);

  if (segments.length === 2) {
    return toResult(owner, repo);
  }

  if (segments[2] === 'tree') {
    const rawSegments = segments.slice(3);
    if (rawSegments.length === 0) return null;

    let decodedRef: string;
    try {
      decodedRef = rawSegments.map((segment) => decodeURIComponent(segment)).join('/');
    } catch {
      return null;
    }

    if (decodedRef.length === 0) return null;
    return toResult(owner, repo, decodedRef);
  }

  return null;
}
