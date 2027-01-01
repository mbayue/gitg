import { describe, expect, it } from 'bun:test';
import type { CommitFiles } from '../github-client';
import { compareFiles } from '../index';

/** A list of files as `path: contents`; the contents stand for the blob SHA. */
const at = (files: Readonly<Record<string, string>>, isComplete = true): CommitFiles => ({
  files: Object.entries(files).map(([path, blob]) => ({ path, blob })),
  isComplete,
});

describe('compareFiles', () => {
  it('finds new, edited, moved and removed files, sorted by path', () => {
    const before = at({
      'same.ts': 'a',
      'b.ts': 'b',
      'old/engine.rs': 'engine',
      'gone.ts': 'gone',
    });
    const after = at({ 'same.ts': 'a', 'b.ts': 'b2', 'engine.rs': 'engine', 'a.ts': 'new' });
    expect(compareFiles(before, after).files).toEqual([
      { path: 'a.ts', change: 'new', from: null },
      { path: 'b.ts', change: 'edited', from: null },
      { path: 'engine.rs', change: 'moved', from: 'old/engine.rs' },
      { path: 'gone.ts', change: 'removed', from: null },
    ]);
    expect(compareFiles(after, after).files).toEqual([]);
  });

  it('calls a file moved only when its old place is empty', () => {
    expect(compareFiles(at({ 'a.ts': 'x' }), at({ 'a.ts': 'x', 'copy.ts': 'x' })).files).toEqual([
      { path: 'copy.ts', change: 'new', from: null },
    ]);
  });

  it('takes files with the same contents by their name first, and each of them once', () => {
    const before = at({ 'a/index.ts': '', 'a/types.ts': '' });
    const after = at({ 'b/other.ts': '', 'b/types.ts': '', 'c/extra.ts': '' });
    expect(compareFiles(before, after).files).toEqual([
      { path: 'b/other.ts', change: 'moved', from: 'a/index.ts' },
      { path: 'b/types.ts', change: 'moved', from: 'a/types.ts' },
      { path: 'c/extra.ts', change: 'new', from: null },
    ]);
  });

  it('leaves out files that gitg never shows', () => {
    const after = at({ 'node_modules/x/index.js': '1', '../up.ts': '2', 'src/a.ts': '3' });
    expect(compareFiles(at({}), after).files).toEqual([
      { path: 'src/a.ts', change: 'new', from: null },
    ]);
  });

  it('excludes unshown removals and does not mistake a promotion for an addition', () => {
    const shared = Array.from({ length: 9999 }, (_, i) => ({ path: `src/${i}.ts`, blob: 'same' }));
    const low = { path: 'deep/sub/file.ts', blob: 'low' };
    const high = { path: 'index.ts', blob: 'high' };
    const before = { files: [low, ...shared, high], isComplete: true };
    expect(compareFiles(before, { files: [...shared, high], isComplete: true })).toEqual({
      files: [],
      isComplete: false,
    });
    const moved = { files: [...shared, high, { path: 'a.ts', blob: low.blob }], isComplete: true };
    expect(compareFiles(before, moved).files).toEqual([
      { path: 'a.ts', change: 'moved', from: low.path },
    ]);
    expect(compareFiles(moved, before).files).toEqual([]);
    const after = { files: [...shared, low], isComplete: true };
    expect(compareFiles(before, after)).toEqual({
      files: [{ path: high.path, change: 'removed', from: null }],
      isComplete: false,
    });
    expect(compareFiles(after, before)).toEqual({
      files: [{ path: high.path, change: 'new', from: null }],
      isComplete: false,
    });
  });

  it('never guesses from an incomplete list', () => {
    const files = { 'a.ts': 'a', 'b.ts': 'b' };
    const edited = { path: 'a.ts', change: 'edited', from: null } as const;
    // `b.ts` is not in the first list, but it may well have been there.
    expect(compareFiles(at({ 'a.ts': 'old' }, false), at(files)).files).toEqual([edited]);
    expect(compareFiles(at(files), at({ 'a.ts': 'old' }, false)).files).toEqual([edited]);
  });
});
