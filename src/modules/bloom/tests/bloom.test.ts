import { describe, expect, it } from 'bun:test';
import {
  arrangeGarden,
  type Bloom,
  findFiles,
  flowerColor,
  growBloom,
  isPetal,
  linksOf,
  MAX_PETALS,
  neighboursOf,
  type Place,
  petalColor,
} from '../index';
import { chain, graphOf, graphOfChains } from './graph-fixture';

const MONOREPO = {
  'packages/app/src/routes': 260,
  'packages/app/src/lib': 180,
  'packages/core': 300,
  'packages/tiny-one': 2,
  'packages/tiny-two': 2,
  'packages/tiny-three': 2,
  docs: 40,
  scripts: 12,
};

/** Every place below this one, the way a person could open them. */
function placesBelow(bloom: Bloom, place: Place): Place[] {
  if (place.garden === null) return [place];
  return [
    place,
    ...place.garden.flowers.flatMap((flower) => placesBelow(bloom, bloom.inside(place, flower))),
  ];
}

const labels = (bloom: Bloom, files: readonly number[]): string[] =>
  files.map((file) => bloom.files[file]?.path ?? '?');

const sorted = (files: readonly number[]): number[] => [...files].sort((a, b) => a - b);

describe('growBloom', () => {
  it('opens a small repository as one flower and a large one as a garden', () => {
    const small = growBloom(graphOfChains({ src: MAX_PETALS }), 'small');
    expect(small.root.garden).toBeNull();
    const large = growBloom(graphOfChains({ src: 240, lib: 240 }), 'large');
    expect(large.root.garden?.flowers.map((flower) => flower.title).sort()).toEqual(['lib', 'src']);
  });

  it('counts only connected files towards the limit', () => {
    const { files, imports } = chain('src', 20);
    const loose = Array.from({ length: 900 }, (_, index) => `docs/${index}.md`);
    const bloom = growBloom(graphOf([...files, ...loose], imports), 'docs');
    expect(bloom.root.garden).toBeNull();
    const flower = bloom.flower(bloom.root);
    expect(flower.petals).toHaveLength(20);
    expect(flower.seeds).toHaveLength(900);
  });

  it('keeps every file exactly once at every level', () => {
    const repositories = [
      graphOfChains(MONOREPO),
      graphOfChains({ 'one/flat/folder': 1300 }),
      graphOfChains(Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`types/t${i}`, 3]))),
    ];
    for (const graph of repositories) {
      const bloom = growBloom(graph, 'every');
      expect(bloom.root.files).toHaveLength(graph.nodes.length);
      for (const place of placesBelow(bloom, bloom.root)) {
        const inside =
          place.garden === null
            ? [
                ...bloom.flower(place).petals.map((petal) => petal.file),
                ...bloom.flower(place).seeds,
              ]
            : place.garden.flowers.flatMap((flower) => flower.files);
        expect(sorted(inside)).toEqual(sorted(place.files));
      }
    }
  });

  it('never leads to a garden of one flower, and always ends in flowers small enough to read', () => {
    for (const folders of [
      { 'a/b/c/d/deep': 700 },
      { 'one/flat/folder': 1300 },
      Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`types/t${i}`, 3])),
    ]) {
      const bloom = growBloom(graphOfChains(folders), 'deep');
      const places = placesBelow(bloom, bloom.root);
      expect(places.length).toBeGreaterThan(2);
      for (const place of places) {
        if (place.garden === null) expect(place.petals).toBeLessThanOrEqual(MAX_PETALS);
        else expect(place.garden.flowers.length).toBeGreaterThan(1);
      }
    }
  });

  it('gives the flowers of a garden different names', () => {
    const flat = Array.from({ length: 900 }, (_, index) => `src/fixture-case-${index}.ts`);
    const imports = flat.slice(1).map((path): [string, string] => [path, 'src/fixture-case-0.ts']);
    const bloom = growBloom(graphOf(flat, imports), 'flat');
    const titles = bloom.root.garden?.flowers.map((flower) => flower.title) ?? [];
    expect(titles.length).toBeGreaterThan(1);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('grows the same garden whatever the order of the snapshot', () => {
    const graph = graphOfChains(MONOREPO);
    const shuffled = {
      ...graph,
      nodes: [...graph.nodes].reverse(),
      edges: [...graph.edges].reverse(),
    };
    const shape = (bloom: Bloom): unknown =>
      placesBelow(bloom, bloom.root).map((place) => ({
        title: place.title,
        files: labels(bloom, place.files),
        ties: place.garden?.ties,
        petals:
          place.garden === null &&
          bloom.flower(place).petals.map((petal) => [petal.file, petal.angle, petal.length]),
      }));
    expect(shape(growBloom(shuffled, 'same'))).toEqual(shape(growBloom(graph, 'same')));
  });

  it('counts the imports between two flowers in both directions', () => {
    const app = chain('app', 240);
    const core = chain('core', 240);
    const between: [string, string][] = [
      ['app/f0000.ts', 'core/f0000.ts'],
      ['app/f0001.ts', 'core/f0000.ts'],
      ['core/f0002.ts', 'app/f0000.ts'],
    ];
    const bloom = growBloom(
      graphOf([...app.files, ...core.files], [...app.imports, ...core.imports, ...between]),
      'ties',
    );
    expect(bloom.root.garden?.ties).toEqual([{ from: 0, to: 1, count: 3 }]);
  });
});

describe('one flower', () => {
  it('gives longer files longer petals and never overlaps two of them', () => {
    const bloom = growBloom(
      graphOf(
        [
          { path: 'src/short.ts', lines: 5 },
          { path: 'src/middle.ts', lines: 200 },
          { path: 'src/long.ts', lines: 2000 },
        ],
        [
          ['src/short.ts', 'src/middle.ts'],
          ['src/middle.ts', 'src/long.ts'],
        ],
      ),
      'petals',
    );
    const flower = bloom.flower(bloom.root);
    const length = new Map(
      flower.petals.map((petal) => [bloom.files[petal.file]?.name, petal.length]),
    );
    expect(length.get('short.ts')).toBeLessThan(length.get('middle.ts') ?? 0);
    expect(length.get('middle.ts')).toBeLessThan(length.get('long.ts') ?? 0);
    const angles = flower.petals.map((petal) => petal.angle).sort((a, b) => a - b);
    angles.slice(1).forEach((angle, index) => {
      expect(angle - (angles[index] ?? 0)).toBeGreaterThan(flower.step * 0.99);
    });
    expect(angles.at(-1)).toBeLessThan(Math.PI * 2);
  });

  it('links petals both ways', () => {
    const bloom = growBloom(graphOf(['a.ts', 'b.ts'], [['a.ts', 'b.ts']]), 'links');
    const [a, b] = bloom.flower(bloom.root).petals.toSorted((x, y) => x.file - y.file);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    if (a === undefined || b === undefined) throw new Error('expected two petals');
    expect(a.imports).toEqual([b]);
    expect(b.importedBy).toEqual([a]);
    expect(a.importedBy).toEqual([]);
  });

  it('clamps negative and non-finite line counts without poisoning petal lengths', () => {
    const bloom = growBloom(
      graphOf(
        [
          { path: 'src/neg.ts', lines: -50 },
          { path: 'src/nan.ts', lines: Number.NaN },
          { path: 'src/ok.ts', lines: 120 },
        ],
        [
          ['src/neg.ts', 'src/ok.ts'],
          ['src/nan.ts', 'src/ok.ts'],
        ],
      ),
      'safe-lines',
    );
    const flower = bloom.flower(bloom.root);
    expect(flower.petals.every((petal) => Number.isFinite(petal.length) && petal.length > 0)).toBe(
      true,
    );
    for (const petal of flower.petals) {
      expect(petalColor(flower, petal, false)).toMatch(/^#[0-9a-f]{6}$/i);
      expect(petalColor(flower, petal, true)).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(flowerColor(0, false)).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('grows from an empty repository', () => {
    const bloom = growBloom(graphOf([]), 'empty');
    expect(bloom.root.garden).toBeNull();
    expect(bloom.flower(bloom.root)).toMatchObject({ petals: [], seeds: [], groups: [] });
  });
});

describe('imports', () => {
  it('counts an import once, and never a file importing itself', () => {
    const bloom = growBloom(
      graphOf(
        ['a.ts', 'b.ts'],
        [
          ['a.ts', 'b.ts'],
          ['a.ts', 'b.ts'],
          ['a.ts', 'a.ts'],
        ],
      ),
      'once',
    );
    expect(linksOf(bloom, 0)).toEqual({ imports: [1], importedBy: [] });
  });

  it('links an imported directory to the source files directly in it', () => {
    const bloom = growBloom(
      graphOf(
        [
          'main.go',
          'store/store.go',
          { path: 'store/store_test.go', fileClass: 'test' },
          'store/sql/sql.go',
        ],
        [['main.go', 'store']],
        ['store'],
      ),
      'go',
    );
    const main = bloom.fileByKey('file:main.go') ?? -1;
    expect(labels(bloom, linksOf(bloom, main).imports)).toEqual(['store/store.go']);
    expect(isPetal(bloom, bloom.fileByKey('file:store/sql/sql.go') ?? -1)).toBe(false);
  });
});

describe('labels', () => {
  it('names files with the same name by the folder that tells them apart', () => {
    const bloom = growBloom(
      graphOf([
        'only.rs',
        'crates/ast/src/lib.rs',
        'crates/hir/src/lib.rs',
        'web/index.ts',
        'api/index.ts',
        'mod.rs',
        'src/mod.rs',
      ]),
      'labels',
    );
    expect(Object.fromEntries(bloom.files.map((file) => [file.path, file.label]))).toEqual({
      'only.rs': 'only.rs',
      'crates/ast/src/lib.rs': 'ast/src/lib.rs',
      'crates/hir/src/lib.rs': 'hir/src/lib.rs',
      'web/index.ts': 'web/index.ts',
      'api/index.ts': 'api/index.ts',
      'mod.rs': 'mod.rs',
      'src/mod.rs': 'src/mod.rs',
    });
  });

  it('shortens a long one, and never gives two files the same label', () => {
    const paths = ['one/a/b/c/index.ts', 'two/a/b/c/index.ts', 'two/x/b/c/index.ts'];
    const fileLabels = growBloom(graphOf(paths), 'labels').files.map((file) => file.label);
    expect(fileLabels).toEqual(['one/…/index.ts', 'two/…/index.ts', 'x/…/index.ts']);
  });

  it('keeps labels unique when shortening across depths would collide, and terminates on duplicate paths', () => {
    const colliding = ['x/a/c/d/index.ts', 'a/b/c/d/index.ts', 'y/b/c/d/index.ts'];
    const uniqueLabels = growBloom(graphOf(colliding), 'collide').files.map((file) => file.label);
    expect(new Set(uniqueLabels).size).toBe(colliding.length);

    const dupGraph = graphOf(['dup/index.ts', 'other/index.ts']);
    const withDup = {
      ...dupGraph,
      nodes: [
        ...dupGraph.nodes,
        {
          key: 'file:dup/index.ts#2',
          attributes: { kind: 'file' as const, path: 'dup/index.ts', label: 'index.ts' },
        },
      ],
    };
    expect(growBloom(withDup, 'dup').files).toHaveLength(3);
  });
});

describe('neighboursOf', () => {
  const app = chain('app', 240);
  const core = chain('core', 240);
  const docs = chain('docs', 240);
  const bloom = growBloom(
    graphOf(
      [...app.files, ...core.files, ...docs.files],
      [
        ...app.imports,
        ...core.imports,
        ...docs.imports,
        ['app/f0000.ts', 'core/f0000.ts'],
        ['app/f0001.ts', 'core/f0000.ts'],
        ['core/f0002.ts', 'app/f0000.ts'],
        ['docs/f0000.ts', 'app/f0005.ts'],
      ],
    ),
    'neighbours',
  );
  const place = bloom.placeOfFolder('app');
  const read = (file: number | null): unknown[] =>
    neighboursOf(bloom, place, file).map(({ flower, incoming, outgoing }) => [
      flower.title,
      incoming,
      outgoing,
    ]);

  it('counts imports in and out for a whole flower, strongest first', () => {
    expect(read(null)).toEqual([
      ['core', 1, 2],
      ['docs', 1, 0],
    ]);
  });

  it('counts only the imports of one file', () => {
    expect(read(bloom.fileByKey('file:app/f0001.ts') ?? -1)).toEqual([['core', 0, 1]]);
    expect(read(bloom.fileByKey('file:app/f0100.ts') ?? -1)).toEqual([]);
  });
});

describe('finding a place', () => {
  const bloom = growBloom(graphOfChains(MONOREPO), 'find');

  it('leads from any file to the flower that holds it', () => {
    for (const [file, { path }] of bloom.files.entries()) {
      const place = bloom.placeOfFile(file);
      expect(place.garden).toBeNull();
      expect(labels(bloom, place.files)).toContain(path);
    }
  });

  it('follows a trail back to the same place, and stops where a trail makes no sense', () => {
    const place = bloom.placeOfFile(bloom.fileByKey('file:docs/f0003.ts') ?? -1);
    expect(place.trail.length).toBeGreaterThan(0);
    expect(bloom.follow(place.trail)).toBe(place);
    expect(bloom.follow([999, 2])).toBe(bloom.root);
  });

  it('opens a folder at the deepest place that holds all of it', () => {
    expect(bloom.placeOfFolder('packages/core').title).toBe('packages/core');
    expect(bloom.placeOfFolder('packages/core/').title).toBe('packages/core');
    expect(bloom.placeOfFolder('packages')).toBe(bloom.root);
    expect(bloom.placeOfFolder('not/here')).toBe(bloom.root);
  });
});

describe('findFiles', () => {
  const bloom = growBloom(
    graphOf(
      ['src/graph/index.ts', 'src/graph.ts', 'src/my-graph.ts', 'docs/graphs/readme.md', 'a.ts'],
      [['a.ts', 'src/my-graph.ts']],
    ),
    'find',
  );

  it('puts names before paths, and lists matching folders', () => {
    const found = findFiles(bloom, ' Graph ');
    expect(labels(bloom, found.files)).toEqual([
      'src/graph.ts',
      'src/my-graph.ts',
      'docs/graphs/readme.md',
      'src/graph/index.ts',
    ]);
    expect(found.folders).toEqual([
      { path: 'src/graph', files: 1 },
      { path: 'docs/graphs', files: 1 },
    ]);
  });

  it('finds a full path first, matches partial folder paths, and needs two letters', () => {
    expect(labels(bloom, findFiles(bloom, 'src/graph.ts').files)).toEqual(['src/graph.ts']);
    expect(findFiles(bloom, 'docs/graphs').folders).toEqual([{ path: 'docs/graphs', files: 1 }]);
    expect(findFiles(bloom, 'g')).toEqual({ files: [], folders: [] });
    expect(findFiles(bloom, 'constructor')).toEqual({ files: [], folders: [] });
  });

  it('matches multi-segment partial folder paths without listing every descendant', () => {
    const nested = growBloom(
      graphOf(['packages/app/src/routes/home.ts', 'packages/app/src/lib/util.ts']),
      'nested',
    );
    expect(findFiles(nested, 'app/src').folders).toEqual([{ path: 'packages/app/src', files: 2 }]);
  });
});

describe('arrangeGarden', () => {
  const bloom = growBloom(graphOfChains(MONOREPO), 'arrange');
  const garden = bloom.root.garden;
  if (garden === null) throw new Error('the fixture must open as a garden');

  it.each([
    ['desktop', { x: 460, y: 66, width: 960, height: 800 }, 22],
    ['phone', { x: 4, y: 58, width: 382, height: 351 }, 13],
    ['wide and low', { x: 460, y: 66, width: 1400, height: 420 }, 22],
  ])('stands every flower inside a %s area without touching another', (_name, area, label) => {
    const spots = arrangeGarden(garden, area, label);
    expect(spots).toHaveLength(garden.flowers.length);
    spots.forEach((spot, index) => {
      expect(spot.radius).toBeGreaterThan(8);
      expect(spot.x - spot.radius).toBeGreaterThanOrEqual(area.x - 0.01);
      expect(spot.x + spot.radius).toBeLessThanOrEqual(area.x + area.width + 0.01);
      expect(spot.y - spot.radius).toBeGreaterThanOrEqual(area.y - 0.01);
      expect(spot.y + spot.radius + label).toBeLessThanOrEqual(area.y + area.height + 0.01);
      for (const other of spots.slice(index + 1)) {
        const distance = Math.hypot(other.x - spot.x, other.y - spot.y);
        expect(distance).toBeGreaterThan(other.radius + spot.radius);
      }
    });
    expect(arrangeGarden(garden, area, label)).toEqual(spots);
  });

  it('gives a flower with more files more room', () => {
    const spots = arrangeGarden(garden, { x: 0, y: 0, width: 900, height: 700 }, 20);
    const radiusOf = (title: string): number =>
      spots[garden.flowers.findIndex((flower) => flower.title === title)]?.radius ?? 0;
    expect(radiusOf('packages/core')).toBeGreaterThan(radiusOf('docs'));
  });

  it('returns finite spots even when the area is collapsed to zero', () => {
    const spots = arrangeGarden(garden, { x: 10, y: 20, width: 0, height: 0 }, 20);
    expect(spots).toHaveLength(garden.flowers.length);
    expect(
      spots.every(
        (spot) =>
          Number.isFinite(spot.x) && Number.isFinite(spot.y) && Number.isFinite(spot.radius),
      ),
    ).toBe(true);
  });
});
