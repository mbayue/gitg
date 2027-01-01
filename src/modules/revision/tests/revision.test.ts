import { describe, expect, it } from 'bun:test';
import type { RevisionItem } from '@/api/contracts';
import {
  isOpenedByCommit,
  joinRevisions,
  matchRevisions,
  revisionText,
  typedCommit,
  typedRevision,
} from '@/modules/revision';

const SHA = '7352a0ab98c3ee89607abf498ff8b6155b055b7e';

const named = (ref: string, sha: string | null = SHA): RevisionItem => ({
  ref,
  sha,
  title: null,
  committedAt: null,
});
const commit = (sha: string, title: string): RevisionItem => ({
  ref: sha,
  sha,
  title,
  committedAt: '2027-01-01T00:00:00Z',
});

describe('revisionText', () => {
  it('names the branch or tag with its commit', () => {
    expect(revisionText({ ref: 'main', commitSha: SHA })).toBe('main at commit 7352a0a');
  });

  it('says a commit once, also when it was typed short or in capitals', () => {
    for (const ref of [SHA, '7352a0a', '7352A0AB']) {
      expect(revisionText({ ref, commitSha: SHA })).toBe('commit 7352a0a');
    }
  });

  it('does not mistake a branch that looks like a commit for one', () => {
    expect(isOpenedByCommit({ ref: 'deadbeef', commitSha: SHA })).toBe(false);
  });
});

describe('matchRevisions', () => {
  it('finds names anywhere in them, and commits by message or the start of their SHA', () => {
    const names = [named('main'), named('feature/Door'), named('v1.0', null)];
    expect(matchRevisions(names, ' door ').map(({ ref }) => ref)).toEqual(['feature/Door']);
    expect(matchRevisions(names, '')).toEqual(names);

    const door = commit(SHA, 'Fix the door');
    const commits = [door, commit('b'.repeat(40), 'Paint')];
    expect(matchRevisions(commits, 'DOOR')).toEqual([door]);
    expect(matchRevisions(commits, '7352a')).toEqual([door]);
    // Three letters are a word, not a commit.
    expect(matchRevisions(commits, 'bbb')).toEqual([]);
  });
});

describe('joinRevisions', () => {
  it('keeps the first of two equal names, which knows its commit', () => {
    const joined = joinRevisions([named('v1')], [named('v1', null), named('v10', null)]);
    expect(joined).toEqual([named('v1'), named('v10', null)]);
  });
});

describe('typedRevision', () => {
  it('offers what no list has', () => {
    expect(typedRevision([named('main')], 'release/9', 'branch')).toBe('release/9');
    expect(typedRevision([], 'abcdef1', 'commit')).toBe('abcdef1');
  });

  it('offers nothing that is listed, empty, or cannot be a name', () => {
    expect(typedRevision([named('main')], 'main', 'branch')).toBeNull();
    expect(typedRevision([commit(SHA, 'Fix')], '7352a0a', 'commit')).toBeNull();
    // Capitals do not make it another one.
    expect(typedRevision([named('main')], 'MAIN', 'branch')).toBeNull();
    expect(typedRevision([commit(SHA, 'Fix')], '7352A0A', 'commit')).toBeNull();
    expect(typedRevision([], '  ', 'tag')).toBeNull();
    expect(typedRevision([], 'two words', 'tag')).toBeNull();
    expect(typedRevision([], 'door', 'commit')).toBeNull();
  });
});

describe('typedCommit', () => {
  it('reads a short SHA only where commits are looked for, a full one everywhere', () => {
    expect(typedCommit('7352A0A', 'commit')).toBe('7352a0a');
    // This can be the name of a branch.
    expect(typedCommit('7352a0a', 'branch')).toBeNull();
    expect(typedCommit(SHA.toUpperCase(), 'tag')).toBe(SHA);
    expect(typedCommit('main', 'commit')).toBeNull();
  });
});
