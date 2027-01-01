import { describe, expect, it } from 'bun:test';
import type { RepositoryChanges } from '@/api/contracts';
import { growBloom } from '@/modules/bloom';
import { compareImports, countChanges, countWords, readChanges } from '@/modules/changes';
import { type ParsedGraph, parseGraphBody } from '@/modules/graph';

const changesOf = (files: RepositoryChanges['files']): RepositoryChanges => ({
  relation: 'ahead',
  base: { sha: 'a'.repeat(40), title: null, committedAt: null },
  from: 'a'.repeat(40),
  head: 'b'.repeat(40),
  files,
  isComplete: true,
});

/** A stored `Graph` with these files, and imports given as pairs of paths. */
const graphOf = (
  files: readonly string[],
  imports: readonly (readonly [string, string])[] = [],
): ParsedGraph =>
  parseGraphBody({
    analysisId: '11111111-2222-4333-8444-555555555555',
    sha: 'b'.repeat(40),
    truncated: false,
    graph: {
      options: {},
      attributes: {},
      nodes: files.map((path) => ({
        key: `file:${path}`,
        attributes: { kind: 'file', path, label: path, fileClass: 'source' },
      })),
      edges: imports.map(([source, target]) => ({
        key: `${source}>${target}`,
        source: `file:${source}`,
        target: `file:${target}`,
        attributes: { type: 'imports' },
      })),
    },
  });

const NOW = ['README.md', 'src/app.ts', 'src/lib/deep/engine.ts', 'docs/a.md'];

describe('readChanges', () => {
  const bloom = growBloom(graphOf(NOW), 'changes');
  const fileOf = (path: string): number => bloom.fileByKey(`file:${path}`) ?? -1;

  it('finds the petal of every changed file, and where a moved one came from', () => {
    const read = readChanges(
      bloom,
      changesOf([
        { path: 'README.md', change: 'edited', from: null },
        { path: 'docs/a.md', change: 'new', from: null },
        { path: 'src/app.ts', change: 'moved', from: 'app.ts' },
        // Over the limit of the `Analysis`, so there is no petal to light up.
        { path: 'src/left-out.ts', change: 'new', from: null },
      ]),
    );
    expect([...read.changeOf]).toEqual([
      [fileOf('README.md'), 'edited'],
      [fileOf('docs/a.md'), 'new'],
      [fileOf('src/app.ts'), 'moved'],
    ]);
    expect([...read.movedFrom]).toEqual([[fileOf('src/app.ts'), 'app.ts']]);
    expect(read.fallen).toEqual([]);
  });

  it('puts a removed file near what is left of its folder', () => {
    const { fallen } = readChanges(
      bloom,
      changesOf(
        ['docs/b.md', 'src/lib/old/gone.ts', 'tools/gone.sh'].map((path) => ({
          path,
          change: 'removed',
          from: null,
        })),
      ),
    );
    expect(fallen).toEqual([
      { path: 'docs/b.md', near: fileOf('docs/a.md') },
      { path: 'src/lib/old/gone.ts', near: fileOf('src/lib/deep/engine.ts') },
      { path: 'tools/gone.sh', near: fileOf('README.md') },
    ]);
  });

  it('does not put a removed file in a flower it was never in', () => {
    const nested = growBloom(graphOf(['src/app.ts']), 'nested');
    const gone = changesOf([{ path: 'tools/gone.sh', change: 'removed', from: null }]);
    expect(readChanges(nested, gone).fallen).toEqual([{ path: 'tools/gone.sh', near: null }]);
  });

  it('counts the changes of one place', () => {
    const read = readChanges(
      bloom,
      changesOf([
        { path: 'README.md', change: 'edited', from: null },
        { path: 'src/app.ts', change: 'edited', from: null },
      ]),
    );
    expect(countChanges(read, [fileOf('src/app.ts'), fileOf('docs/a.md')], 2)).toEqual({
      new: 0,
      edited: 1,
      moved: 0,
      removed: 2,
    });
  });
});

describe('countWords', () => {
  it('names only what there is', () => {
    expect(countWords({ new: 1200, edited: 2, moved: 1, removed: 3 })).toBe(
      `${new Intl.NumberFormat().format(1200)} new, 2 edited, 1 moved and 3 removed`,
    );
    expect(countWords({ new: 0, edited: 2, moved: 0, removed: 1 })).toBe('2 edited and 1 removed');
    expect(countWords({ new: 0, edited: 2, moved: 0, removed: 0 })).toBe('2 edited');
    expect(countWords({ new: 0, edited: 0, moved: 0, removed: 0 })).toBe('');
  });
});

describe('compareImports', () => {
  it('counts new and lost imports, but not one between files that only moved', () => {
    const before = graphOf(
      ['a.ts', 'b.ts', 'c.ts'],
      [
        ['a.ts', 'b.ts'],
        ['a.ts', 'c.ts'],
      ],
    );
    const after = graphOf(
      ['a.ts', 'lib/b.ts', 'c.ts'],
      [
        ['a.ts', 'lib/b.ts'],
        ['c.ts', 'a.ts'],
        ['c.ts', 'lib/b.ts'],
      ],
    );
    const moved = changesOf([{ path: 'lib/b.ts', change: 'moved', from: 'b.ts' }]);
    expect(compareImports(before, after, moved)).toEqual({ added: 2, gone: 1 });
    expect(compareImports(before, after, changesOf([]))).toEqual({ added: 3, gone: 2 });
  });
});
