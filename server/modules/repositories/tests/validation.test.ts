import { describe, expect, it } from 'bun:test';
import { ownerSchema, repoNameSchema, revisionRefSchema, safeRelativePathSchema } from '../index';

describe('ownerSchema', () => {
  it.each(['octocat', 'a', 'gitg', 'my-org', 'Bayu-Erich', 'a'.repeat(39)])(
    'accepts the valid GitHub handle %p',
    (owner) => {
      expect(ownerSchema.safeParse(owner).success).toBe(true);
    },
  );

  it.each([
    '',
    'a'.repeat(40),
    '-leading',
    'trailing-',
    'double--hyphen',
    'has space',
    'has_underscore',
    'has.dot',
    'emoji😀',
  ])('rejects the invalid GitHub handle %p', (owner) => {
    expect(ownerSchema.safeParse(owner).success).toBe(false);
  });
});

describe('repoNameSchema', () => {
  it.each(['gitg', 'a', '.github', 'my.repo', 'repo_name', 'repo-name', 'a'.repeat(100)])(
    'accepts the valid repository name %p',
    (repo) => {
      expect(repoNameSchema.safeParse(repo).success).toBe(true);
    },
  );

  it.each(['', '.', '..', 'a'.repeat(101), 'has space', 'has/slash', 'has\\slash', 'emoji😀'])(
    'rejects the invalid repository name %p',
    (repo) => {
      expect(repoNameSchema.safeParse(repo).success).toBe(false);
    },
  );
});

describe('revisionRefSchema', () => {
  it('accepts an absent ref', () => {
    expect(revisionRefSchema.safeParse(undefined).success).toBe(true);
  });

  it.each(['main', 'feature/add-file-tree', 'v1.2.3', 'a'.repeat(255), 'deadbeef'.repeat(5)])(
    'accepts the valid revision ref %p',
    (ref) => {
      expect(revisionRefSchema.safeParse(ref).success).toBe(true);
    },
  );

  it.each([
    '',
    'has space',
    'has\ttab',
    'has\u0000nul',
    'has\u0007bell',
    'a'.repeat(256),
    'a..b',
    'bad~ref',
    'head^1',
    'foo@{0}',
    'branch.lock',
    '/leading',
    'trailing/',
    'main//feat',
    '@',
    'bad:ref',
  ])('rejects the invalid revision ref %p', (ref) => {
    expect(revisionRefSchema.safeParse(ref).success).toBe(false);
  });
});

describe('safeRelativePathSchema', () => {
  it.each([
    'src/index.ts',
    'package.json',
    '.github/workflows/ci.yml',
    'docs/README.md',
    'a/b/c/d.txt',
    'deep/.hidden/file',
  ])('accepts the safe relative path %p', (path) => {
    expect(safeRelativePathSchema.safeParse(path).success).toBe(true);
  });

  it.each([
    '',
    '.',
    '..',
    'src/./index.ts',
    'src/../secret',
    '../escape',
    '/etc/passwd',
    'src\\windows',
    'C:/Windows/System32',
    'c:relative',
    'C:\\Windows',
    'a\u0000b',
    'a\u0001control',
    'a\u007fdel',
    'src/',
    'src//index.ts',
    'trailing/',
  ])('rejects the unsafe path %p', (path) => {
    expect(safeRelativePathSchema.safeParse(path).success).toBe(false);
  });
});
