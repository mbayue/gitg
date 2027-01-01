import { describe, expect, it } from 'bun:test';
import { computeBlastRadius, type ParsedGraph } from '@/modules/graph';
import {
  type Bloom,
  flowersOutside,
  gardenReach,
  growBloom,
  isLit,
  type Reach,
  type ReachFinder,
  reachFinder,
} from '..';
import { chain, graphOf } from './graph-fixture';

/** Two equally short ways from `core` to `app`, and a file that nothing connects to them. */
const DIAMOND = graphOf(
  ['core.ts', 'a.ts', 'b.ts', 'app.ts', 'main.ts', 'alone.ts'],
  [
    ['a.ts', 'core.ts'],
    ['b.ts', 'core.ts'],
    ['app.ts', 'a.ts'],
    ['app.ts', 'b.ts'],
    ['main.ts', 'app.ts'],
  ],
);

/** `cmd/main.go` imports the folder `store`; `store/sql.go` is also imported by its own name. */
const imported = graphOf(
  ['store/db.go', 'store/sql.go', 'cmd/main.go', 'cmd/run.go', 'tool.go'],
  [
    ['cmd/main.go', 'store'],
    ['tool.go', 'store/sql.go'],
    ['cmd/run.go', 'cmd/main.go'],
  ],
  ['store'],
);
const WITH_FOLDER: ParsedGraph = {
  ...imported,
  edges: [
    ...imported.edges,
    ...['store/db.go', 'store/sql.go'].map((path) => ({
      key: `c:${path}`,
      source: 'folder:store',
      target: `file:${path}`,
      attributes: { type: 'contains' as const },
    })),
  ],
};

interface Setup {
  readonly bloom: Bloom;
  readonly finder: ReachFinder;
  readonly file: (path: string) => number;
  readonly paths: (files: readonly number[]) => string[];
  readonly reach: (key: string) => Reach;
}

function setup(graph: ParsedGraph): Setup {
  const bloom = growBloom(graph, 'acme/app');
  const finder = reachFinder(graph, bloom);
  return {
    bloom,
    finder,
    file: (path) => bloom.fileByKey(`file:${path}`) ?? -1,
    paths: (files) => files.map((file) => bloom.files[file]?.path ?? ''),
    reach: (key) => {
      const reach = finder.reachOf(key);
      if (reach === null) throw new Error(`nothing by the key ${key}`);
      return reach;
    },
  };
}

describe('reachFinder', () => {
  it('lists the files a change reaches by how many steps away they are', () => {
    const { reach, paths, file } = setup(DIAMOND);
    const core = reach('file:core.ts');
    expect(core.steps.map((step) => paths(step).sort())).toEqual([
      ['a.ts', 'b.ts'],
      ['app.ts'],
      ['main.ts'],
    ]);
    expect(core.count).toBe(4);
    expect(core.stepOf[file('core.ts')]).toBe(0);
    expect(core.stepOf[file('main.ts')]).toBe(3);
    expect(core.stepOf[file('alone.ts')]).toBe(-1);
    expect(paths(core.reachedFrom(file('app.ts'))).sort()).toEqual(['a.ts', 'b.ts']);
    expect(reach('file:alone.ts')).toMatchObject({ count: 0, steps: [] });
  });

  it.each([
    ['imports of files', DIAMOND],
    ['imports of folders', WITH_FOLDER],
  ])('counts the same files as the Summary for %s', (_, graph) => {
    const { reach } = setup(graph);
    for (const { key } of graph.nodes) {
      const counted = computeBlastRadius(graph, key);
      const here = reach(key);
      expect(here.count).toBe(counted.depths.size - counted.seedIds.size);
      expect(here.steps.map((step) => step.length)).toEqual(
        counted.hopGroups.map((group) => group.nodes.length),
      );
    }
  });

  it('tells files that import a folder from files that import the file', () => {
    const { reach, paths } = setup(WITH_FOLDER);
    const sql = reach('file:store/sql.go');
    expect(paths(sql.steps[0] ?? []).sort()).toEqual(['cmd/main.go', 'tool.go']);
    expect(sql.direct).toBe(1);
    const store = reach('folder:store');
    expect(paths(store.seeds).sort()).toEqual(['store/db.go', 'store/sql.go']);
    expect(store.count).toBe(3);
  });

  it('counts a file once that several changed files reach, and no changed file', () => {
    const { finder, file, paths } = setup(DIAMOND);
    const both = finder.reachOfFiles([file('a.ts'), file('b.ts')]);
    expect(both.seeds).toEqual([file('a.ts'), file('b.ts')]);
    expect(both.steps.map(paths)).toEqual([['app.ts'], ['main.ts']]);
    expect(both).toMatchObject({ count: 2, direct: 1 });
    // `a.ts` imports `core.ts`, but it changed itself, so the change does not have to get there.
    const chain = finder.reachOfFiles([file('core.ts'), file('a.ts')]);
    expect(chain.stepOf[file('a.ts')]).toBe(0);
    expect(chain.steps.map((step) => paths(step).sort())).toEqual([
      ['app.ts', 'b.ts'],
      ['main.ts'],
    ]);
    expect(finder.reachOfFiles([])).toMatchObject({ count: 0, seeds: [], steps: [] });
    expect(
      finder.routesTo(both, file('main.ts')).map((route) => paths(route.files).join()),
    ).toContain('a.ts,app.ts,main.ts');
  });

  it('knows nothing about a key that is not in the graph', () => {
    expect(setup(DIAMOND).finder.reachOf('file:gone.ts')).toBeNull();
  });

  it('finds every shortest route, from the file that changes to the one it reaches', () => {
    const { reach, finder, file, paths } = setup(DIAMOND);
    const core = reach('file:core.ts');
    const routes = finder.routesTo(core, file('main.ts'));
    expect(routes.map((route) => paths(route.files)).sort()).toEqual([
      ['core.ts', 'a.ts', 'app.ts', 'main.ts'],
      ['core.ts', 'b.ts', 'app.ts', 'main.ts'],
    ]);
    expect(routes[0]?.folders).toEqual([null, null, null, null]);
    expect(finder.routesTo(core, file('alone.ts'))).toEqual([]);
    expect(finder.routesTo(reach('file:main.ts'), file('core.ts'))).toEqual([]);
  });

  it('names the folder where a route goes through one', () => {
    const { reach, finder, file, paths } = setup(WITH_FOLDER);
    const [route] = finder.routesTo(reach('file:store/db.go'), file('cmd/run.go'));
    expect(paths(route?.files ?? [])).toEqual(['store/db.go', 'cmd/main.go', 'cmd/run.go']);
    expect(route?.folders).toEqual([null, 'store', null]);
    const [fromFolder] = finder.routesTo(reach('folder:store'), file('cmd/run.go'));
    expect(paths(fromFolder?.files ?? []).slice(-2)).toEqual(['cmd/main.go', 'cmd/run.go']);
    expect(fromFolder?.folders).toContain('store');
  });
});

describe('a change in a garden', () => {
  // Every file imports the next one, and `server` starts by importing the last file of `shared`.
  const shared = chain('shared', 250);
  const server = chain('server', 250);
  const graph = graphOf(
    [...shared.files, ...server.files],
    [...shared.imports, ...server.imports, ['server/f0249.ts', 'shared/f0000.ts']],
  );
  const { bloom, reach, file } = setup(graph);
  const from = reach('file:shared/f0002.ts');
  const { garden } = bloom.root;
  const indexOf = (path: string): number => garden?.flowerOf[file(path)] ?? -1;

  it('counts the reached files of each flower by step, and how the change crosses over', () => {
    const seen = gardenReach(bloom.root, from);
    const { atStep = [] } = seen.flowers[indexOf('shared/f0000.ts')] ?? {};
    expect(atStep.slice(0, 5)).toEqual([1, 1, 1, 0, 0]);
    expect(seen.flowers[indexOf('server/f0000.ts')]?.atStep.slice(0, 5)).toEqual([0, 0, 0, 1, 1]);
    expect(seen.ties).toEqual([
      { from: indexOf('shared/f0000.ts'), to: indexOf('server/f0000.ts'), count: 1, step: 3 },
    ]);
    expect(gardenReach(bloom.placeOfFile(0), from)).toEqual({ flowers: [], ties: [] });
  });

  it('shows the smallest place that holds all of it', () => {
    expect(bloom.placeOfFiles([...from.seeds, ...from.steps.flat()])).toBe(bloom.root);
    const near = [file('shared/f0000.ts'), file('shared/f0002.ts')];
    expect(bloom.placeOfFiles(near)).toBe(bloom.placeOfFile(file('shared/f0002.ts')));
    expect(
      flowersOutside(bloom.placeOfFile(file('shared/f0002.ts')), from.steps.flat()),
    ).toMatchObject([{ garden: bloom.root, incoming: 250 }]);
  });

  it('lights what the change has reached so far, or only the files of a route', () => {
    const third = file('server/f0249.ts');
    expect(isLit({ reach: from, upTo: 2, route: null }, third)).toBe(false);
    expect(isLit({ reach: from, upTo: 3, route: null }, third)).toBe(true);
    const route = { files: [file('shared/f0002.ts'), third], joined: true };
    expect(isLit({ reach: from, upTo: 9, route }, file('shared/f0001.ts'))).toBe(false);
    expect(isLit({ reach: from, upTo: 0, route }, third)).toBe(true);
  });
});
