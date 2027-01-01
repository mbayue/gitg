import { describe, expect, it } from 'bun:test';
import type { RevisionItem } from '@/api/contracts';
import {
  enteredRevision,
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

describe('enteredRevision', () => {
  const main = named('main');
  const fix = named('fix-zebra', 'c'.repeat(40));
  const at = { ref: SHA, sha: SHA };

  it('opens an exact name or a pasted commit at any time', () => {
    for (const found of ['looking', 'some', 'all'] as const) {
      expect(enteredRevision([main, named('main-2')], ' main ', 'branch', found)).toBe(main);
      expect(enteredRevision([], SHA.toUpperCase(), 'tag', found)).toEqual({
        ref: SHA.toUpperCase(),
        sha: SHA,
      });
      // As the commit, for a branch can have moved on since it was listed.
      expect(enteredRevision([main, named('next')], SHA, 'branch', found)).toEqual(at);
    }
  });

  it('opens a pasted commit, not one that mentions it', () => {
    const revert = commit('a'.repeat(40), 'Revert 7352a0a');
    const pasted = commit(SHA, 'Fix the door');
    const open = (items: RevisionItem[]) => enteredRevision(items, '7352A0A', 'commit', 'all');
    expect(open([revert, pasted])).toEqual(at);
    expect(open([revert])).toEqual({ ref: '7352A0A', sha: '7352a0a' });
    // Too short to tell two commits apart.
    expect(open([pasted, commit(`7352a0a${'0'.repeat(33)}`, 'Paint')])).toBeNull();
  });

  it('completes a name only when it is the one that starts like this', () => {
    const zebra = named('zebra/stripes', null);
    expect(enteredRevision([zebra], 'zebra', 'branch', 'all')).toBe(zebra);
    expect(enteredRevision([zebra], 'zebra', 'branch', 'some')).toBeNull();
    expect(enteredRevision([zebra], 'zebra', 'branch', 'looking')).toBeNull();
    expect(enteredRevision([zebra, fix], 'zebra', 'branch', 'all')).toBeNull();
    // It can be the name of a tag, which the list of branches does not have.
    expect(enteredRevision([fix], 'zebra', 'branch', 'all')).toBeNull();
    expect(enteredRevision([main], '7352a0a', 'branch', 'all')).toEqual(at);
    expect(enteredRevision([main], 'MAIN', 'branch', 'all')).toBe(main);
  });

  it('opens what no list has once the search is over', () => {
    for (const found of ['some', 'all'] as const) {
      expect(enteredRevision([], 'zebra', 'tag', found)).toEqual({ ref: 'zebra', sha: null });
    }
    expect(enteredRevision([], 'zebra', 'tag', 'looking')).toBeNull();
    expect(enteredRevision([], 'two words', 'tag', 'all')).toBeNull();
  });

  it('opens the only commit with a message', () => {
    const door = commit(SHA, 'Fix the door');
    expect(enteredRevision([door], 'door', 'commit', 'all')).toBe(door);
    expect(enteredRevision([], 'window', 'commit', 'all')).toBeNull();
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
