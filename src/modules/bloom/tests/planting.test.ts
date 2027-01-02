import { describe, expect, it } from 'bun:test';
import type { ParsedGraph } from '@/modules/graph';
import { type Bloom, growBloom, MAX_PETALS, type Place, type Planting, paintOf } from '../index';
import { chain, type FixtureFile, graphOf } from './graph-fixture';

const PLANTINGS: readonly Planting[] = ['folder', 'package', 'community'];

/** A monorepo with a package inside another, files outside any, and lone files. */
function monorepo(size: number, packages: Readonly<Record<string, string>>): ParsedGraph {
  const parts = ['packages/app/src', 'packages/app/plugins/one', 'packages/core', 'docs'].map(
    (folder, community) => {
      const part = chain(folder, size);
      return {
        ...part,
        files: part.files.map((file): FixtureFile => ({ ...file, community })),
      };
    },
  );
  const lone = ['README.md', 'packages/note.md'].map((path, index) => ({
    path,
    community: 90 + index,
    fileClass: 'doc',
    complexity: null,
  }));
  return graphOf(
    [...parts.flatMap(({ files }) => files), ...lone],
    parts.flatMap(({ imports }) => imports),
    [],
    packages,
  );
}

const PACKAGES = {
  'packages/app': '@mock/app',
  'packages/app/plugins/one': '@mock/plugin',
  'packages/core': '@mock/core',
};

function placesBelow(bloom: Bloom, place: Place): Place[] {
  if (place.garden === null) return [place];
  return [
    place,
    ...place.garden.flowers.flatMap((flower) => placesBelow(bloom, bloom.inside(place, flower))),
  ];
}

const titles = (bloom: Bloom): string[] =>
  (bloom.root.garden?.flowers ?? []).map((flower) => flower.title).sort();

const filesOf = (bloom: Bloom, title: string): string[] =>
  (bloom.root.garden?.flowers.find((flower) => flower.title === title)?.files ?? []).map(
    (file) => bloom.files[file]?.path ?? '?',
  );

describe('planting', () => {
  it('shows every file exactly once at every level, however it is planted', () => {
    for (const size of [6, 500]) {
      const graph = monorepo(size, PACKAGES);
      for (const planting of PLANTINGS) {
        const bloom = growBloom(graph, 'every', planting);
        expect(bloom.planting).toBe(planting);
        expect(bloom.root.files).toHaveLength(size * 4 + 2);
        for (const place of placesBelow(bloom, bloom.root)) {
          const flower = place.garden === null ? bloom.flower(place) : null;
          const inside =
            flower === null
              ? (place.garden?.flowers ?? []).flatMap((entry) => entry.files)
              : [...flower.petals.map((petal) => petal.file), ...flower.seeds];
          expect(inside.toSorted((a, b) => a - b)).toEqual(place.files.toSorted((a, b) => a - b));
          if (place.garden === null) expect(place.petals).toBeLessThanOrEqual(MAX_PETALS);
        }
      }
    }
  });

  it('gives a file to the innermost package around it, and keeps the rest together', () => {
    const bloom = growBloom(monorepo(6, PACKAGES), 'packages', 'package');
    expect(titles(bloom)).toEqual([
      '@mock/app',
      '@mock/core',
      '@mock/plugin',
      'Outside any package',
    ]);
    const appFiles = filesOf(bloom, '@mock/app');
    expect(appFiles.length).toBeGreaterThan(0);
    expect(appFiles.every((path) => path.startsWith('packages/app/src/'))).toBe(true);
    expect(filesOf(bloom, 'Outside any package')).toContain('packages/note.md');
  });

  it('gives what is in no other package to the package at the top', () => {
    const bloom = growBloom(monorepo(6, { ...PACKAGES, '': 'mock' }), 'packages', 'package');
    expect(titles(bloom)).toEqual(['@mock/app', '@mock/core', '@mock/plugin', 'mock']);
    expect(filesOf(bloom, 'mock')).toContain('README.md');
  });

  it('only names a folder that the flower holds completely', () => {
    const bloom = growBloom(monorepo(6, PACKAGES), 'packages', 'package');
    const folders = new Map(
      bloom.root.garden?.flowers.map((flower) => [flower.title, flower.folderPath]),
    );
    expect(folders.get('@mock/core')).toBe('packages/core');
    expect(folders.get('@mock/plugin')).toBe('packages/app/plugins/one');
    expect(folders.get('@mock/app')).toBeNull();
    expect(folders.get('Outside any package')).toBeNull();
  });

  it('tells packages with the same name apart', () => {
    const graph = monorepo(6, { 'packages/app': 'same', 'packages/core': 'same' });
    expect(titles(growBloom(graph, 'same', 'package'))).toEqual([
      'Outside any package',
      'same in packages/app',
      'same in packages/core',
    ]);
  });

  it('names a community after its busiest file, and keeps small ones together', () => {
    const bloom = growBloom(monorepo(6, {}), 'communities', 'community');
    expect(titles(bloom)).toHaveLength(5);
    expect(titles(bloom)).toContain('Files on their own');
    expect(filesOf(bloom, 'Files on their own').sort()).toEqual(['README.md', 'packages/note.md']);
    expect(titles(bloom).filter((title) => title.startsWith('Around '))).toHaveLength(4);
  });

  it('keeps the largest groups when there are too many for one garden', () => {
    const parts = Array.from({ length: 40 }, (_, index) => chain(`packages/p${index}`, 5));
    const packages = Object.fromEntries(
      parts.map((_, index) => [`packages/p${index}`, `p${index}`]),
    );
    const graphWith = (lone: readonly string[]): ParsedGraph =>
      graphOf(
        [...parts.flatMap(({ files }) => files), ...lone],
        parts.flatMap(({ imports }) => imports),
        [],
        packages,
      );
    for (const [lone, smaller] of [
      [[], 22],
      [['README.md'], 23],
    ] as const) {
      const bloom = growBloom(graphWith(lone), 'many', 'package');
      expect(bloom.root.garden?.flowers).toHaveLength(19);
      expect(filesOf(bloom, `${smaller} smaller packages`)).toHaveLength(smaller * 5);
      expect(filesOf(bloom, 'Outside any package')).toEqual([...lone]);
    }
  });

  it('offers only what makes a garden, and grows by folder instead', () => {
    const { files, imports } = chain('src', 6);
    const bloom = growBloom(graphOf(files, imports, [], { '': 'mock' }), 'one', 'package');
    expect(bloom.plantings).toEqual(['folder']);
    expect(bloom.planting).toBe('folder');
    expect(bloom.root.garden).toBeNull();
  });

  it('grows the same garden whatever the order of the snapshot', () => {
    const graph = monorepo(6, PACKAGES);
    const shuffled = {
      ...graph,
      nodes: [...graph.nodes].reverse(),
      edges: [...graph.edges].reverse(),
    };
    for (const planting of PLANTINGS) {
      const shape = (source: ParsedGraph): unknown =>
        growBloom(source, 'same', planting).root.garden?.flowers;
      expect(shape(shuffled)).toEqual(shape(graph));
    }
  });
});

describe('colours', () => {
  const graph = graphOf(
    [
      { path: 'a.ts', complexity: 0.01 },
      { path: 'b.ts', complexity: 0.5 },
      { path: 'b.test.ts', fileClass: 'test', complexity: 0.5 },
      { path: 'c.md', fileClass: 'doc', complexity: null },
      { path: 'd.bin', fileClass: 'something new', complexity: 0.029 },
    ],
    [
      ['a.ts', 'b.ts'],
      ['b.test.ts', 'b.ts'],
    ],
  );
  const bloom = growBloom(graph, 'colours');

  it.each([true, false])('explains every colour that a file has (dark: %p)', (dark) => {
    for (const coloring of ['type', 'complexity'] as const) {
      const paint = paintOf(bloom, coloring, dark);
      const legend = paint.legendOf(bloom.root.files);
      expect(new Set(legend.map(({ color }) => color)).size).toBe(legend.length);
      for (const { color, files } of legend) {
        const same = bloom.root.files.filter((file) => paint.ofFile(file) === color);
        expect(same).toHaveLength(files);
      }
      expect(legend.reduce((sum, { files }) => sum + files, 0)).toBe(bloom.files.length);
    }
  });

  it('names types and steps of complexity in order', () => {
    const labels = (coloring: 'type' | 'complexity'): string[] =>
      paintOf(bloom, coloring, false)
        .legendOf(bloom.root.files)
        .map(({ label, files }) => `${label}: ${files}`);
    expect(labels('type')).toEqual(['Source: 2', 'Test: 1', 'Doc: 1', 'Other: 1']);
    expect(labels('complexity')).toEqual([
      '0 to 2: 1',
      '3 to 6: 1',
      '35 or more: 2',
      'Not measured: 1',
    ]);
  });

  it('colours by how many commits changed a file, and by none before they are counted', () => {
    const labels = (paint: ReturnType<typeof paintOf>): string[] =>
      paint.legendOf(bloom.root.files).map(({ label, files }) => `${label}: ${files}`);
    const counts = [0, 2, 3, 11, 12];
    const commits = { key: 'counted', countOf: (file: number) => counts[file] ?? 0 };
    for (const dark of [true, false]) {
      expect(labels(paintOf(bloom, 'commits', dark, null, commits))).toEqual([
        '0: 1',
        '1 or 2: 1',
        '3 to 5: 1',
        '6 to 11: 1',
        '12 or more: 1',
      ]);
      expect(labels(paintOf(bloom, 'commits', dark))).toEqual(['Not counted: 5']);
    }
    // The picture is only drawn again when the key says that it is another one.
    expect(paintOf(bloom, 'commits', false).dye?.key).not.toBe(
      paintOf(bloom, 'commits', false, null, commits).dye?.key,
    );
  });

  it('counts only the files in sight, and still explains the colours next door', () => {
    const legend = paintOf(bloom, 'type', false).legendOf([0]);
    expect(legend.map(({ files }) => files).filter((files) => files > 0)).toEqual([1]);
    expect(legend).toHaveLength(4);
  });

  it('has nothing to explain while colours only tell flowers apart', () => {
    const paint = paintOf(bloom, 'flower', false);
    expect(paint.dye).toBeNull();
    expect(paint.legendOf(bloom.root.files)).toEqual([]);
  });

  it('shows what changed instead, with a sign that is not a colour', () => {
    const changes = {
      key: 'one..two',
      changeOf: new Map([
        [0, 'new'],
        [1, 'edited'],
        [2, 'moved'],
      ] as const),
    };
    for (const dark of [true, false]) {
      const paint = paintOf(bloom, 'type', dark, changes);
      const legend = paint.legendOf(bloom.root.files);
      expect(legend.map(({ label, files }) => `${label}: ${files}`)).toEqual([
        'New: 1',
        'Edited: 1',
        'Moved: 1',
        'Not changed: 2',
      ]);
      expect(new Set(legend.map(({ color }) => color)).size).toBe(4);
      const marks = [0, 1, 2, 3].map((file) => paint.dye?.markOf?.(file));
      expect(marks).toEqual([null, 'line', 'dots', null]);
    }
  });

  it('mixes the colours of a flower by their share', () => {
    const garden = growBloom(monorepo(6, PACKAGES), 'mix', 'package');
    const flower = garden.root.garden?.flowers.find(({ title }) => title === 'Outside any package');
    if (flower === undefined) throw new Error('expected a flower');
    const paint = paintOf(garden, 'type', false);
    expect(paint.ofFlower(flower)).toMatch(
      /^linear-gradient\(90deg, #\w{6} 0\.0% 75\.0%, #\w{6} 75\.0% 100\.0%\)$/,
    );
  });
});
