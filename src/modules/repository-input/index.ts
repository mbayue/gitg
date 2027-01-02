/**
 * The entry screen's one rule for what a repository input means.
 *
 * Accepted: `owner/repo`, an `https://github.com/owner/repo` link (optional
 * trailing slash, optional `.git`), a `/tree/<ref>` link, which also fills the
 * Revision, and the link of a pull request. Everything else is rejected with a sentence that says what to
 * fix. This module is pure: no DOM, no fetch, no storage.
 */

export type ParsedRepositoryInput =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid'; readonly message: string }
  | {
      readonly kind: 'valid';
      readonly owner: string;
      readonly repo: string;
      /** Revision from a `/tree/<ref>` link, or `null` for the default branch. */
      readonly ref: string | null;
      /** The number from a `/pull/<number>` link. */
      readonly pull?: number;
    };

const MESSAGES = {
  unrecognized: 'Use owner/repo, like honojs/hono, or an https://github.com link.',
  nonHttps: 'Use an https:// GitHub link, or owner/repo.',
  otherHost: 'Only github.com repositories are supported. Use owner/repo or a github.com link.',
  credentials:
    'Remove the username and password from the link. Use the token field under "Branch or private access" instead.',
  missingRepo: 'Add the repository name, like github.com/owner/repo.',
  extraSegments: 'Use the link of a repository, a branch or a pull request.',
  missingRef: 'Add the branch, tag or commit after /tree/.',
  badName: 'That does not look like a GitHub repository. Use owner/repo.',
} as const;

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]+$/;
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
/** A bare `host.tld/path` input, e.g. `github.com/owner/repo`. */
const HOST_LIKE_PATTERN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i;
/** A `.` or `..` path segment anywhere in the input. */
const DOT_SEGMENT_PATTERN = /(^|\/)\.\.?(\/|$)/;

function invalid(message: string): ParsedRepositoryInput {
  return { kind: 'invalid', message };
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function stripGitSuffix(repo: string): string {
  return repo.endsWith('.git') ? repo.slice(0, -'.git'.length) : repo;
}

function valid(owner: string, repo: string, ref: string | null): ParsedRepositoryInput {
  const name = stripGitSuffix(repo);
  if (
    !OWNER_PATTERN.test(owner) ||
    !REPO_PATTERN.test(name) ||
    name === '.' ||
    name === '..' ||
    name.length === 0 ||
    name.length > 100
  ) {
    return invalid(MESSAGES.badName);
  }
  return { kind: 'valid', owner, repo: name, ref };
}

function parseLink(value: string): ParsedRepositoryInput {
  const withScheme = SCHEME_PATTERN.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return invalid(MESSAGES.unrecognized);
  }

  if (url.protocol !== 'https:') return invalid(MESSAGES.nonHttps);
  if (url.username.length > 0 || url.password.length > 0) return invalid(MESSAGES.credentials);
  if (url.hostname.toLowerCase() !== 'github.com') return invalid(MESSAGES.otherHost);

  const segments: string[] = [];
  for (const raw of url.pathname.split('/')) {
    if (raw.length === 0) continue;
    const decoded = decodeSegment(raw);
    if (decoded === null) return invalid(MESSAGES.badName);
    segments.push(decoded);
  }

  if (segments.length < 2) return invalid(MESSAGES.missingRepo);

  const [owner, repo, third, ...rest] = segments as [string, string, string?, ...string[]];
  if (third === 'tree') {
    const ref = rest.join('/');
    if (ref.length === 0) return invalid(MESSAGES.missingRef);
    return valid(owner, repo, ref);
  }
  if (third === 'pull' && /^[1-9]\d{0,8}$/.test(rest[0] ?? '')) {
    const parsed = valid(owner, repo, null);
    return parsed.kind === 'valid' ? { ...parsed, pull: Number(rest[0]) } : parsed;
  }
  if (third !== undefined) return invalid(MESSAGES.extraSegments);
  return valid(owner, repo, null);
}

function parseBare(value: string): ParsedRepositoryInput {
  const segments = value.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 1) return invalid(MESSAGES.unrecognized);
  const [owner, repo, third] = segments as [string, string, string?];
  if (third !== undefined) return invalid(MESSAGES.extraSegments);
  return valid(owner, repo, null);
}

export function parseRepositoryInput(raw: string): ParsedRepositoryInput {
  const value = raw.trim();
  if (value.length === 0) return { kind: 'empty' };
  if (DOT_SEGMENT_PATTERN.test(value)) return invalid(MESSAGES.badName);

  if (SCHEME_PATTERN.test(value) || HOST_LIKE_PATTERN.test(value)) {
    return parseLink(value);
  }
  if (!value.includes('/')) return invalid(MESSAGES.unrecognized);
  return parseBare(value);
}

/** What the entry screen fills in from validated search parameters. */
export interface RepositoryPrefill {
  /** Canonical `owner/repo`, never the raw link. */
  readonly repository: string;
  readonly ref: string | null;
}

/**
 * Prefills the repository and ref from validated search parameters. Returns
 * `null` when there is nothing valid to fill in. A prefill never starts an
 * analysis; it only fills the fields.
 */
export function prefillRepository(search: {
  readonly repo?: string | undefined;
  readonly ref?: string | undefined;
}): RepositoryPrefill | null {
  if (search.repo === undefined) return null;
  const parsed = parseRepositoryInput(search.repo);
  if (parsed.kind !== 'valid') return null;

  const explicitRef = search.ref?.trim() ?? '';
  return {
    repository: `${parsed.owner}/${parsed.repo}`,
    ref: explicitRef.length > 0 ? explicitRef : parsed.ref,
  };
}

/** A parsed input, or the parts of one the form needs. */
export interface ParsedRepository {
  readonly owner: string;
  readonly repo: string;
  readonly ref?: string | null;
}

/**
 * Builds the start request from the parsed input and the Revision field. The
 * field is trimmed and wins over a ref taken from a `/tree/` link; a blank
 * field falls back to the link's ref, then to the default branch.
 */
export function toStartRequest(
  parsed: ParsedRepository,
  revisionField: string,
): { owner: string; repo: string; ref?: string } {
  const revision = revisionField.trim();
  const ref = revision.length > 0 ? revision : (parsed.ref ?? null);
  return {
    owner: parsed.owner,
    repo: parsed.repo,
    ...(ref === null || ref.length === 0 ? {} : { ref }),
  };
}

/**
 * Guards one form against a second press while the first request is pending.
 * `submit` returns `null` for an ignored press, so the caller leaves its
 * pending state alone. The guard lives outside React state, so two presses in
 * the same tick cannot both start a request.
 */
export function createSubmitOnce<TRequest, TOutcome>(
  action: (request: TRequest) => Promise<TOutcome>,
): (request: TRequest) => Promise<TOutcome> | null {
  let inFlight = false;
  return (request) => {
    if (inFlight) return null;
    inFlight = true;
    return action(request).finally(() => {
      inFlight = false;
    });
  };
}
