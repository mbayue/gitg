import { describe, expect, it } from 'bun:test';
import { parseRepositoryInput, prefillRepository } from '@/modules/repository-input';

/**
 * The parser is the entry screen's one rule for what a repository input means.
 * Every accepted form and every rejected form is pinned here, including the
 * exact message the person sees.
 */

const INVALID_MESSAGES = {
  credentials:
    'Remove the username and password from the link. Use the token field under "Branch or private access" instead.',
  nonHttps: 'Use an https:// GitHub link, or owner/repo.',
  otherHost: 'Only github.com repositories are supported. Use owner/repo or a github.com link.',
  missingRepo: 'Add the repository name, like github.com/owner/repo.',
  extraSegments: 'Use the link of a repository, a branch or a pull request.',
  missingRef: 'Add the branch, tag or commit after /tree/.',
  unrecognized: 'Use owner/repo, like honojs/hono, or an https://github.com link.',
  badName: 'That does not look like a GitHub repository. Use owner/repo.',
} as const;

function invalidMessage(raw: string): string {
  const parsed = parseRepositoryInput(raw);
  expect(parsed.kind).toBe('invalid');
  return parsed.kind === 'invalid' ? parsed.message : '';
}

describe('parseRepositoryInput: accepted forms', () => {
  it('treats blank input as empty, not as an error', () => {
    expect(parseRepositoryInput('')).toEqual({ kind: 'empty' });
    expect(parseRepositoryInput('   ')).toEqual({ kind: 'empty' });
  });

  it('accepts owner/repo', () => {
    expect(parseRepositoryInput('honojs/hono')).toEqual({
      kind: 'valid',
      owner: 'honojs',
      repo: 'hono',
      ref: null,
    });
  });

  it('trims surrounding whitespace', () => {
    expect(parseRepositoryInput('  honojs/hono  ')).toEqual({
      kind: 'valid',
      owner: 'honojs',
      repo: 'hono',
      ref: null,
    });
  });

  it('accepts a trailing slash and a .git suffix in owner/repo', () => {
    expect(parseRepositoryInput('honojs/hono/')).toMatchObject({ kind: 'valid', repo: 'hono' });
    expect(parseRepositoryInput('honojs/hono.git')).toMatchObject({ kind: 'valid', repo: 'hono' });
  });

  it('accepts an https://github.com link', () => {
    expect(parseRepositoryInput('https://github.com/honojs/hono')).toEqual({
      kind: 'valid',
      owner: 'honojs',
      repo: 'hono',
      ref: null,
    });
  });

  it('accepts a scheme-less github.com link', () => {
    expect(parseRepositoryInput('github.com/honojs/hono')).toEqual({
      kind: 'valid',
      owner: 'honojs',
      repo: 'hono',
      ref: null,
    });
  });

  it('accepts a trailing slash and a .git suffix on a link', () => {
    expect(parseRepositoryInput('https://github.com/honojs/hono/')).toMatchObject({
      kind: 'valid',
      repo: 'hono',
    });
    expect(parseRepositoryInput('https://github.com/honojs/hono.git')).toMatchObject({
      kind: 'valid',
      repo: 'hono',
    });
    expect(parseRepositoryInput('https://github.com/honojs/hono.git/')).toMatchObject({
      kind: 'valid',
      repo: 'hono',
    });
  });

  it('ignores query strings and fragments on a link', () => {
    expect(parseRepositoryInput('https://github.com/honojs/hono?tab=readme#install')).toMatchObject(
      {
        kind: 'valid',
        repo: 'hono',
        ref: null,
      },
    );
  });

  it('fills the ref from a /tree/<ref> link', () => {
    expect(parseRepositoryInput('https://github.com/honojs/hono/tree/main')).toEqual({
      kind: 'valid',
      owner: 'honojs',
      repo: 'hono',
      ref: 'main',
    });
  });

  it('keeps slashes inside the ref', () => {
    expect(parseRepositoryInput('https://github.com/honojs/hono/tree/feat/nested/branch')).toEqual({
      kind: 'valid',
      owner: 'honojs',
      repo: 'hono',
      ref: 'feat/nested/branch',
    });
  });

  it('accepts a trailing slash after the ref', () => {
    expect(parseRepositoryInput('https://github.com/honojs/hono/tree/main/')).toMatchObject({
      kind: 'valid',
      ref: 'main',
    });
  });

  it('decodes an escaped ref', () => {
    expect(parseRepositoryInput('https://github.com/honojs/hono/tree/feat%2Fone')).toMatchObject({
      kind: 'valid',
      ref: 'feat/one',
    });
  });

  it('accepts a commit-sha ref', () => {
    expect(
      parseRepositoryInput(
        'https://github.com/honojs/hono/tree/0123456789abcdef0123456789abcdef01234567',
      ),
    ).toMatchObject({ kind: 'valid', ref: '0123456789abcdef0123456789abcdef01234567' });
  });
});

describe('parseRepositoryInput: pull request links', () => {
  it('reads the number, whichever part of the pull request is open', () => {
    for (const rest of ['', '/', '/files', '/commits/0a1b2c3', '/files#diff-1', '?w=1']) {
      expect(parseRepositoryInput(`https://github.com/honojs/hono/pull/12${rest}`)).toEqual({
        kind: 'valid',
        owner: 'honojs',
        repo: 'hono',
        ref: null,
        pull: 12,
      });
    }
  });

  it('rejects one without a number', () => {
    for (const rest of ['pull', 'pull/new', 'pull/0', 'pulls', 'pull/12x']) {
      expect(invalidMessage(`https://github.com/honojs/hono/${rest}`)).toBe(
        INVALID_MESSAGES.extraSegments,
      );
    }
  });
});

describe('parseRepositoryInput: rejected forms', () => {
  it('rejects another host', () => {
    expect(invalidMessage('https://gitlab.com/honojs/hono')).toBe(INVALID_MESSAGES.otherHost);
    expect(invalidMessage('https://gist.github.com/honojs/hono')).toBe(INVALID_MESSAGES.otherHost);
    expect(invalidMessage('gitlab.com/honojs/hono')).toBe(INVALID_MESSAGES.otherHost);
  });

  it('rejects a non-HTTPS link', () => {
    expect(invalidMessage('http://github.com/honojs/hono')).toBe(INVALID_MESSAGES.nonHttps);
    expect(invalidMessage('git://github.com/honojs/hono')).toBe(INVALID_MESSAGES.nonHttps);
  });

  it('rejects credentials in the link', () => {
    expect(invalidMessage('https://user:secret@github.com/honojs/hono')).toBe(
      INVALID_MESSAGES.credentials,
    );
    expect(invalidMessage('https://token@github.com/honojs/hono')).toBe(
      INVALID_MESSAGES.credentials,
    );
  });

  it('rejects a link without a repository name', () => {
    expect(invalidMessage('https://github.com/')).toBe(INVALID_MESSAGES.missingRepo);
    expect(invalidMessage('https://github.com/honojs')).toBe(INVALID_MESSAGES.missingRepo);
    expect(invalidMessage('https://github.com/honojs/')).toBe(INVALID_MESSAGES.missingRepo);
  });

  it('rejects extra path segments', () => {
    expect(invalidMessage('https://github.com/honojs/hono/blob/main/README.md')).toBe(
      INVALID_MESSAGES.extraSegments,
    );
    expect(invalidMessage('https://github.com/honojs/hono/issues')).toBe(
      INVALID_MESSAGES.extraSegments,
    );
    expect(invalidMessage('honojs/hono/extra')).toBe(INVALID_MESSAGES.extraSegments);
  });

  it('rejects a /tree/ link with no ref', () => {
    expect(invalidMessage('https://github.com/honojs/hono/tree')).toBe(INVALID_MESSAGES.missingRef);
    expect(invalidMessage('https://github.com/honojs/hono/tree/')).toBe(
      INVALID_MESSAGES.missingRef,
    );
  });

  it('rejects something that is not a repository at all', () => {
    expect(invalidMessage('honojs')).toBe(INVALID_MESSAGES.unrecognized);
    expect(invalidMessage('not a repository')).toBe(INVALID_MESSAGES.unrecognized);
  });

  it('rejects names that are not GitHub names, including path traversal', () => {
    expect(invalidMessage('owner/re po')).toBe(INVALID_MESSAGES.badName);
    expect(invalidMessage('https://github.com/../..')).toBe(INVALID_MESSAGES.badName);
    expect(invalidMessage('https://github.com/owner/.git')).toBe(INVALID_MESSAGES.badName);
    expect(invalidMessage('https://github.com/owner/repo%2Fextra')).toBe(INVALID_MESSAGES.badName);
  });

  it('enforces GitHub owner and repository length and hyphen rules', () => {
    expect(invalidMessage('owner-/repo')).toBe(INVALID_MESSAGES.badName);
    expect(invalidMessage('own--er/repo')).toBe(INVALID_MESSAGES.badName);
    expect(invalidMessage(`${'a'.repeat(40)}/repo`)).toBe(INVALID_MESSAGES.badName);
    expect(invalidMessage(`owner/${'r'.repeat(101)}`)).toBe(INVALID_MESSAGES.badName);
    expect(parseRepositoryInput(`${'a'.repeat(39)}/${'r'.repeat(100)}`).kind).toBe('valid');
  });
});

describe('prefillRepository', () => {
  it('returns the canonical repository and ref from validated search parameters', () => {
    expect(prefillRepository({ repo: 'honojs/hono', ref: 'main' })).toEqual({
      repository: 'honojs/hono',
      ref: 'main',
    });
  });

  it('takes the ref from a /tree/ link when no ref parameter is given', () => {
    expect(prefillRepository({ repo: 'https://github.com/honojs/hono/tree/feat/one' })).toEqual({
      repository: 'honojs/hono',
      ref: 'feat/one',
    });
  });

  it('returns null when there is nothing valid to prefill', () => {
    expect(prefillRepository({})).toBeNull();
    expect(prefillRepository({ repo: '' })).toBeNull();
    expect(prefillRepository({ repo: 'https://gitlab.com/honojs/hono' })).toBeNull();
  });
});
