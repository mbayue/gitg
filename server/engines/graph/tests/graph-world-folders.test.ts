import { describe, expect, it } from 'bun:test';
import type { Dependency, ImportReference, Package, ParsedSnapshot } from '../../parser/index';
import {
  buildGraph,
  type GraphBuildResult,
  type GraphEngineInputFile,
  projectWorld,
  WORLD_MAX_ISLANDS,
  type WorldGraphExport,
  type WorldProjection,
} from '../index';

/**
 * The folder rule of the World projection: repositories whose Packages are not
 * a monorepo become folder Worlds, with import-weighted Bridges. Fixtures copy
 * the shapes of stored analyses (`elysiajs/elysia`, `mock/gitg`) so the rule is
 * checked against the numbers the design pins, without the network.
 */

function file(path: string, fileClass: GraphEngineInputFile['fileClass'] = 'source') {
  return { path, size: 10, fileClass };
}

function pkg(rootPath: string, name: string): Package {
  return {
    ecosystem: 'npm',
    manager: 'bun',
    name,
    rootPath,
    manifestPath: `${rootPath === '' ? '' : `${rootPath}/`}package.json`,
  };
}

function dep(packageRootPath: string, name: string, kind: Dependency['kind']): Dependency {
  return {
    ecosystem: 'npm',
    name,
    kind,
    manifestPath: `${packageRootPath === '' ? '' : `${packageRootPath}/`}package.json`,
    packageRootPath,
  };
}

function importOf(fromPath: string, targetPath: string): ImportReference {
  return {
    fromPath,
    specifier: `./${targetPath.split('/').at(-1)}`,
    line: 1,
    typeOnly: false,
    resolution: { kind: 'file', targetPath },
  };
}

function parsed(
  options: {
    readonly packages?: readonly Package[];
    readonly dependencies?: readonly Dependency[];
    readonly importReferences?: readonly ImportReference[];
  } = {},
): ParsedSnapshot {
  return {
    importReferences: [...(options.importReferences ?? [])],
    packages: [...(options.packages ?? [])],
    dependencies: [...(options.dependencies ?? [])],
    fileMetrics: [],
    diagnostics: [],
    truncated: false,
  };
}

function exported(result: GraphBuildResult): WorldGraphExport {
  return JSON.parse(result.serialized) as WorldGraphExport;
}

function graphOf(
  files: readonly GraphEngineInputFile[],
  snapshot: ParsedSnapshot = parsed(),
): WorldGraphExport {
  return exported(
    buildGraph({ repository: { owner: 'octo', name: 'repo' }, files, parsed: snapshot }),
  );
}

function island(world: WorldProjection, label: string) {
  const found = world.islands.find((entry) => entry.label === label);
  if (found === undefined) throw new Error(`missing island ${label}`);
  return found;
}

/** `count` files directly under `folder`, named `stem-<n>.ts`. */
function filesUnder(
  folder: string,
  count: number,
  fileClass: GraphEngineInputFile['fileClass'] = 'source',
  stem = 'file',
): GraphEngineInputFile[] {
  return Array.from({ length: count }, (_, index) =>
    file(
      `${folder === '' ? '' : `${folder}/`}${stem}-${String(index).padStart(3, '0')}.ts`,
      fileClass,
    ),
  );
}

/**
 * The `elysiajs/elysia` shape: 296 files in `test` (180), `example` (47),
 * `src` (40), `.github` (8) and at the root (21); 178 imports from `test` into
 * `src` and 40 from `example` into `src`.
 */
function elysiaGraph(): WorldGraphExport {
  const files: GraphEngineInputFile[] = [
    ...filesUnder('test/core', 20, 'test', 'core'),
    ...filesUnder('test/lifecycle', 14, 'test', 'life'),
    ...filesUnder('test/type-system', 13, 'test', 'type'),
    ...filesUnder('test/validator', 13, 'test', 'validator'),
    ...filesUnder('test', 120, 'test', 'rest'),
    ...filesUnder('example', 47, 'source', 'example'),
    ...filesUnder('src/adapter', 10, 'source', 'adapter'),
    ...filesUnder('src/universal', 7, 'source', 'universal'),
    ...filesUnder('src', 22, 'source', 'root'),
    ...filesUnder('.github', 8, 'config', 'ci'),
    ...filesUnder('', 21, 'config', 'root'),
  ];
  files.push(file('src/index.ts', 'entry'));

  const imports: ImportReference[] = [];
  const testFiles = files.filter((entry) => entry.path.startsWith('test/'));
  const exampleFiles = files.filter((entry) => entry.path.startsWith('example/'));
  const srcFiles = files.filter((entry) => entry.path.startsWith('src/'));
  for (let index = 0; index < 178; index += 1) {
    const source = testFiles[index % testFiles.length]?.path;
    const target = srcFiles[index % srcFiles.length]?.path;
    if (source !== undefined && target !== undefined) imports.push(importOf(source, target));
  }
  for (let index = 0; index < 40; index += 1) {
    const source = exampleFiles[index % exampleFiles.length]?.path;
    const target = srcFiles[index % srcFiles.length]?.path;
    if (source !== undefined && target !== undefined) imports.push(importOf(source, target));
  }

  return graphOf(files, parsed({ importReferences: imports }));
}

/** The `mock/gitg` shape: six top-level folders and nine root files, no imports. */
function mockGitgGraph(): WorldGraphExport {
  return graphOf([
    ...filesUnder('src/lib', 2, 'source', 'lib'),
    ...filesUnder('src/components', 1, 'source', 'component'),
    ...filesUnder('src/main', 1, 'source', 'main'),
    ...filesUnder('src/test', 1, 'test', 'test'),
    ...filesUnder('src', 6, 'source', 'src'),
    ...filesUnder('services/api', 3, 'source', 'api'),
    ...filesUnder('internal/handler', 2, 'source', 'handler'),
    ...filesUnder('.github/workflows', 1, 'config', 'ci'),
    ...filesUnder('assets', 1, 'asset', 'logo'),
    ...filesUnder('cmd/server', 1, 'source', 'server'),
    ...filesUnder('', 9, 'config', 'root'),
  ]);
}

describe('projectWorld in a folder world', () => {
  it('projects the elysia shape into folder islands with import-weighted bridges', () => {
    const world = projectWorld({ graph: elysiaGraph() });

    expect(world.level).toBe('folders');
    expect(world.islands.map((entry) => ({ label: entry.label, files: entry.files }))).toEqual([
      { label: 'test', files: 180 },
      { label: 'example', files: 47 },
      { label: 'src', files: 40 },
      { label: 'repository root', files: 21 },
      { label: '.github', files: 8 },
    ]);

    const test = island(world, 'test');
    const example = island(world, 'example');
    const src = island(world, 'src');
    expect(test.kind).toBe('folder');
    expect(src.path).toBe('src');
    expect(world.bridges).toEqual([
      { from: example.key, to: src.key, weight: 40 },
      { from: test.key, to: src.key, weight: 178 },
    ]);
    expect(world.islands.find((entry) => entry.kind === 'root')?.label).toBe('repository root');
    expect(world.truncated).toBe(false);
  });

  it('carries each folder island’s largest sub-folders with their file counts', () => {
    const world = projectWorld({ graph: elysiaGraph() });

    expect(island(world, 'src').subfolders).toEqual([
      { path: 'src/adapter', label: 'adapter', files: 10 },
      { path: 'src/universal', label: 'universal', files: 7 },
    ]);
    expect(island(world, 'test').subfolders).toEqual([
      { path: 'test/core', label: 'core', files: 20 },
      { path: 'test/lifecycle', label: 'lifecycle', files: 14 },
      { path: 'test/type-system', label: 'type-system', files: 13 },
    ]);
  });

  it('projects the mock/gitg shape into six folder islands and no bridges', () => {
    const world = projectWorld({ graph: mockGitgGraph() });

    expect(world.level).toBe('folders');
    expect(
      world.islands.map((entry) => ({ label: entry.label, kind: entry.kind, files: entry.files })),
    ).toEqual([
      { label: 'src', kind: 'folder', files: 11 },
      { label: 'repository root', kind: 'root', files: 9 },
      { label: 'services', kind: 'folder', files: 3 },
      { label: 'internal', kind: 'folder', files: 2 },
      { label: '.github', kind: 'folder', files: 1 },
      { label: 'assets', kind: 'folder', files: 1 },
      { label: 'cmd', kind: 'folder', files: 1 },
    ]);
    expect(world.bridges).toEqual([]);
  });

  it('keeps the package rule for a monorepo and only falls back to folders otherwise', () => {
    // Three Packages in distinct folders make a package World.
    const packages = [
      pkg('', 'root'),
      pkg('packages/a', 'a'),
      pkg('packages/b', 'b'),
      pkg('packages/c', 'c'),
    ];
    const files = [
      file('package.json', 'config'),
      file('packages/a/index.ts'),
      file('packages/b/index.ts'),
      file('packages/c/index.ts'),
    ];
    const world = projectWorld({
      graph: graphOf(
        files,
        parsed({
          packages,
          dependencies: [dep('packages/a', 'b', 'prod'), dep('packages/b', 'c', 'prod')],
        }),
      ),
    });
    expect(world.level).toBe('packages');
    expect(world.islands.map((entry) => entry.label).sort()).toEqual([
      'a',
      'b',
      'c',
      'repository root',
    ]);
    expect(world.bridges).toHaveLength(2);
  });
});

describe('the folder rule’s fallbacks', () => {
  it('steps into a folder holding more than 80% of the files', () => {
    const world = projectWorld({
      graph: graphOf([
        ...filesUnder('src/routes', 60),
        ...filesUnder('src/adapters', 30),
        ...filesUnder('docs', 5, 'doc'),
        ...filesUnder('scripts', 4, 'config'),
        file('package.json', 'config'),
      ]),
    });

    expect(world.level).toBe('folders');
    expect(world.islands.map((entry) => ({ label: entry.label, path: entry.path }))).toEqual([
      { label: 'routes', path: 'src/routes' },
      { label: 'adapters', path: 'src/adapters' },
      { label: 'docs', path: 'docs' },
      { label: 'scripts', path: 'scripts' },
      { label: 'repository root', path: '' },
    ]);
    expect(world.islands.find((entry) => entry.label === 'src')).toBeUndefined();
  });

  it('keeps a stepped-into folder’s own files as its island', () => {
    const world = projectWorld({
      graph: graphOf([
        ...filesUnder('src/routes', 60),
        ...filesUnder('src/adapters', 28),
        ...filesUnder('src', 2),
        ...filesUnder('docs', 9, 'doc'),
        file('package.json', 'config'),
      ]),
    });

    expect(world.islands.map((entry) => ({ label: entry.label, files: entry.files }))).toEqual([
      { label: 'routes', files: 60 },
      { label: 'adapters', files: 28 },
      { label: 'docs', files: 9 },
      { label: 'src', files: 2 },
      { label: 'repository root', files: 1 },
    ]);
  });

  it('keeps stepping past four levels while fewer than three islands remain', () => {
    const leaf = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const files = ['one', 'two', 'three'].map((name) => file(`${leaf.join('/')}/${name}/index.ts`));
    const world = projectWorld({ graph: graphOf(files) });

    expect(world.islands.map((entry) => entry.path)).toEqual([
      'a/b/c/d/e/f/g/one',
      'a/b/c/d/e/f/g/three',
      'a/b/c/d/e/f/g/two',
    ]);
    expect(world.islands.every((entry) => entry.files === 1)).toBe(true);
    expect(world.islands.some((entry) => entry.path === 'a/b/c/d')).toBe(false);
  });

  it('falls back to file kinds when folders give fewer than three islands', () => {
    const world = projectWorld({
      graph: graphOf([
        file('index.ts', 'source'),
        file('main.ts', 'entry'),
        file('index.test.ts', 'test'),
        file('README.md', 'doc'),
        file('package.json', 'config'),
        file('logo.png', 'asset'),
      ]),
    });

    expect(world.level).toBe('folders');
    expect(
      world.islands.map((entry) => ({ key: entry.key, kind: entry.kind, files: entry.files })),
    ).toEqual([
      { key: 'kind:source', kind: 'kind', files: 2 },
      { key: 'kind:assets', kind: 'kind', files: 1 },
      { key: 'kind:config', kind: 'kind', files: 1 },
      { key: 'kind:docs', kind: 'kind', files: 1 },
      { key: 'kind:tests', kind: 'kind', files: 1 },
    ]);
    expect(world.islands.some((entry) => entry.kind === 'root')).toBe(false);
  });

  it('splits one file kind into one island per file so three files never make one island', () => {
    const world = projectWorld({
      graph: graphOf([file('a.ts'), file('b.ts'), file('c.ts')]),
    });

    expect(world.islands).toHaveLength(3);
    expect(world.islands.map((entry) => entry.label)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(world.islands.every((entry) => entry.files === 1)).toBe(true);
  });

  it('allows fewer than three islands only when the repository has fewer than three files', () => {
    const world = projectWorld({
      graph: graphOf([file('index.ts', 'source'), file('package.json', 'config')]),
    });

    expect(world.islands).toHaveLength(2);
  });

  it('caps at twelve islands, largest first, and merges the rest into everything else', () => {
    const files: GraphEngineInputFile[] = [];
    for (let index = 0; index < 14; index += 1) {
      files.push(...filesUnder(`f${String(index).padStart(2, '0')}`, 20 - index));
    }
    const world = projectWorld({
      graph: graphOf(files),
      diagnostics: [{ path: 'f13/file-000.ts', code: 'source_parse_partial' }],
    });

    expect(world.islands).toHaveLength(WORLD_MAX_ISLANDS);
    expect(world.islands[0]?.files).toBe(20);
    expect(world.islands.at(-1)).toMatchObject({ key: 'other', kind: 'other', files: 24 });
    expect(world.islands.slice(0, -1).map((entry) => entry.files)).toEqual([
      20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10,
    ]);
    expect(world.truncated).toBe(true);
    expect(world.diagnosticsByIsland).toEqual([{ island: 'other', count: 1 }]);
  });

  it('maps each diagnostic to its folder island, and a rootless diagnostic to the root', () => {
    const world = projectWorld({
      graph: elysiaGraph(),
      diagnostics: [
        { path: 'src/adapter/adapter-000.ts', code: 'source_parse_partial' },
        { path: 'test/core/core-000.ts', code: 'source_parse_partial' },
        { path: '.github/ci-000.ts', code: 'source_parse_partial' },
        { path: 'root-000.ts', code: 'source_parse_partial' },
        { path: null, code: 'graph_edges_capped' },
      ],
    });

    const key = (label: string) => island(world, label).key;
    expect(world.diagnosticsByIsland).toEqual(
      [
        { island: key('src'), count: 1 },
        { island: key('test'), count: 1 },
        { island: key('.github'), count: 1 },
        { island: key('repository root'), count: 2 },
      ].sort((left, right) => left.island.localeCompare(right.island)),
    );
  });

  it('is deterministic: the same graph always projects the same world', () => {
    const graph = elysiaGraph();
    const diagnostics = [
      { path: 'src/adapter/adapter-000.ts', code: 'source_parse_partial' },
      { path: null, code: 'graph_edges_capped' },
    ];
    const first = projectWorld({ graph, diagnostics });
    const second = projectWorld({ graph, diagnostics });

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});
