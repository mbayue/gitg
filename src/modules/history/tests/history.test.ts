import { describe, expect, it } from 'bun:test';
import type { RepositoryHistory } from '@/api/contracts';
import { type Bloom, growBloom } from '@/modules/bloom';
import { parseGraphBody } from '@/modules/graph';
import { findHotspots, readHistory } from '../index';

const HEAD = 'b'.repeat(40);

const bloomOf = (files: readonly (readonly [string, string, number | null])[]): Bloom =>
  growBloom(
    parseGraphBody({
      analysisId: 'analysis',
      sha: HEAD,
      truncated: false,
      graph: {
        attributes: {},
        options: { type: 'directed', multi: false, allowSelfLoops: false },
        nodes: files.map(([path, fileClass, complexity]) => ({
          key: `file:${path}`,
          attributes: {
            kind: 'file',
            path,
            label: path,
            fileClass,
            ...(complexity !== null && {
              metrics: {
                path,
                loc: 10,
                importCount: 0,
                exportCount: 0,
                symbolCount: 0,
                complexityScore: complexity / 100,
              },
            }),
          },
        })),
        edges: [],
      },
    }),
    'history',
  );

const commit = (title: string): RepositoryHistory['latest'][number] => ({
  sha: title.padEnd(40, '0'),
  title,
  author: 'Ada',
  committedAt: '2026-06-30T12:00:00.000Z',
});

const historyOf = (files: RepositoryHistory['files']): RepositoryHistory => ({
  head: HEAD,
  since: '2026-04-01T12:00:00.000Z',
  until: '2026-06-30T12:00:00.000Z',
  isComplete: true,
  commits: 20,
  people: 2,
  files,
  latest: [commit('one'), commit('two'), commit('three')],
});

const changed = (path: string, commits: number, latest: number[] = []) => ({
  path,
  commits,
  people: 1,
  latest,
});

describe('the history of the files in a Bloom', () => {
  const bloom = bloomOf([
    ['a.ts', 'source', 40],
    ['quiet.ts', 'source', 90],
  ]);
  const read = readHistory(
    bloom,
    historyOf([changed('a.ts', 7, [0, 2, 9]), changed('not-drawn.ts', 50)]),
  );
  const fileOf = (path: string): number => bloom.fileByKey(`file:${path}`) ?? -1;

  it('gives a file its own commits, newest first', () => {
    const { commits, people, latest } = read.ofFile(fileOf('a.ts'));
    expect({ commits, people }).toEqual({ commits: 7, people: 1 });
    expect(latest.map(({ title }) => title)).toEqual(['one', 'three']);
    expect(read.countOf(fileOf('a.ts'))).toBe(7);
  });

  it('says that nothing changed a file that no commit names', () => {
    expect(read.ofFile(fileOf('quiet.ts'))).toEqual({ commits: 0, people: 0, latest: [] });
    expect(read.countOf(fileOf('quiet.ts'))).toBe(0);
  });
});

describe('complex files that change often', () => {
  const bloom = bloomOf([
    ['both.ts', 'source', 50],
    ['often.ts', 'entry', 20],
    ['simple.ts', 'source', 5],
    ['quiet.ts', 'source', 90],
    ['a.test.ts', 'test', 90],
    ['unmeasured.ts', 'source', null],
  ]);
  const read = readHistory(
    bloom,
    historyOf([
      changed('both.ts', 9),
      changed('often.ts', 12),
      changed('simple.ts', 40),
      changed('quiet.ts', 2),
      changed('a.test.ts', 30),
      changed('unmeasured.ts', 30),
    ]),
  );
  const names = (
    files: readonly number[],
    only: ReadonlySet<number> | null = null,
  ): (string | undefined)[] =>
    findHotspots(bloom, read, files, only).map((file) => bloom.files[file]?.path);

  it('needs both, and lists the most of both first', () => {
    expect(names(bloom.root.files)).toEqual(['both.ts', 'often.ts']);
  });

  it('stays with the files of the open place', () => {
    const often = bloom.fileByKey('file:often.ts') ?? -1;
    expect(names([often])).toEqual(['often.ts']);
    expect(names([])).toEqual([]);
  });

  it('stays with the files that are lit up', () => {
    const both = bloom.fileByKey('file:both.ts') ?? -1;
    expect(names(bloom.root.files, new Set([both]))).toEqual(['both.ts']);
    expect(names(bloom.root.files, new Set())).toEqual([]);
  });
});
