import { describe, expect, it } from 'bun:test';
import type { Dependency, Package, ParsedSnapshot } from '../../parser/index';
import {
  buildGraph,
  type GraphBuildResult,
  type GraphEngineInputFile,
  projectWorld,
  WORLD_MAX_ISLANDS,
  type WorldGraphExport,
} from '../index';

/**
 * The World projection at package level, on a fixture graph shaped like
 * `colinhacks/zod`: eight workspace Packages plus the repository root, nine
 * `depends_on` bridges, seven of them into `zod`.
 */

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

function file(path: string, fileClass: GraphEngineInputFile['fileClass'] = 'source') {
  return { path, size: 10, fileClass };
}

function parsed(packages: readonly Package[], dependencies: readonly Dependency[]): ParsedSnapshot {
  return {
    importReferences: [],
    packages: [...packages],
    dependencies: [...dependencies],
    fileMetrics: [],
    diagnostics: [],
    truncated: false,
  };
}

const ZOD_PACKAGES: readonly Package[] = [
  pkg('', 'zod-monorepo'),
  pkg('packages/bench', '@zod/benchmarks'),
  pkg('packages/docs', '@zod/docs'),
  pkg('packages/integration', '@zod/integration'),
  pkg('packages/mini', '@zod/mini'),
  pkg('packages/resolution', '@zod/resolution'),
  pkg('packages/treeshake', '@zod/treeshaking'),
  pkg('packages/tsc', '@zod/tsc-perftest'),
  pkg('packages/zod', 'zod'),
];

const ZOD_DEPENDENCIES: readonly Dependency[] = [
  dep('packages/bench', 'zod', 'dev'),
  dep('packages/docs', 'react', 'prod'),
  dep('packages/integration', '@zod/mini', 'prod'),
  dep('packages/integration', 'zod', 'prod'),
  // A Package that lists zod as both dev and peer is still one bridge.
  dep('packages/mini', 'zod', 'dev'),
  dep('packages/mini', 'zod', 'peer'),
  dep('packages/resolution', '@zod/mini', 'prod'),
  dep('packages/resolution', 'zod', 'prod'),
  dep('packages/treeshake', 'zod', 'dev'),
  dep('packages/tsc', 'zod', 'dev'),
  dep('', 'zod', 'dev'),
];

const ZOD_FILES: readonly GraphEngineInputFile[] = [
  file('package.json', 'config'),
  file('README.md', 'doc'),
  file('.github/workflows/ci.yml', 'config'),
  file('packages/bench/bench.ts', 'source'),
  file('packages/docs/index.mdx', 'doc'),
  file('packages/integration/index.ts', 'source'),
  file('packages/mini/index.ts', 'source'),
  file('packages/resolution/index.ts', 'source'),
  file('packages/treeshake/index.ts', 'source'),
  file('packages/tsc/index.ts', 'source'),
  file('packages/zod/src/index.ts', 'entry'),
  file('packages/zod/src/core.ts', 'source'),
  file('packages/zod/src/v4/index.ts', 'source'),
];

/** The builder's own serialization: every node and edge carries its attributes. */
function exported(result: GraphBuildResult): WorldGraphExport {
  return JSON.parse(result.serialized) as WorldGraphExport;
}

function zodGraph() {
  return buildGraph({
    repository: { owner: 'colinhacks', name: 'zod' },
    files: ZOD_FILES,
    parsed: parsed(ZOD_PACKAGES, ZOD_DEPENDENCIES),
  });
}

describe('projectWorld at package level', () => {
  it('projects the zod fixture into nine islands and nine bridges, seven into zod', () => {
    const graph = exported(zodGraph());
    const world = projectWorld({ graph });

    expect(world.level).toBe('packages');
    expect(world.islands).toHaveLength(9);
    expect(world.bridges).toHaveLength(9);

    const zodIsland = world.islands.find((island) => island.label === 'zod');
    expect(zodIsland).toBeDefined();
    if (zodIsland === undefined) throw new Error('missing zod island');
    const intoZod = world.bridges.filter((bridge) => bridge.to === zodIsland.key);
    expect(intoZod).toHaveLength(7);
    expect(new Set(intoZod.map((bridge) => bridge.from)).size).toBe(7);
  });

  it('names the root island and counts only files outside every package', () => {
    const graph = exported(zodGraph());
    const world = projectWorld({ graph });

    const root = world.islands.find((island) => island.kind === 'root');
    expect(root?.label).toBe('repository root');
    expect(root?.files).toBe(3);
    expect(root?.subfolders.map((folder) => folder.path)).toEqual(['.github']);

    const zod = world.islands.find((island) => island.label === 'zod');
    expect(zod?.files).toBe(3);
    expect(zod?.subfolders).toEqual([{ path: 'packages/zod/src', label: 'src', files: 3 }]);
  });

  it('matches a bridge per package pair even when a package declares both dev and peer', () => {
    const graph = exported(zodGraph());
    const world = projectWorld({ graph });
    const mini = world.islands.find((island) => island.label === '@zod/mini');
    const zod = world.islands.find((island) => island.label === 'zod');
    if (mini === undefined || zod === undefined) throw new Error('missing islands');

    const between = world.bridges.filter(
      (bridge) => bridge.from === mini.key && bridge.to === zod.key,
    );
    expect(between).toEqual([{ from: mini.key, to: zod.key, weight: 1 }]);
  });

  it('maps each diagnostic to the deepest island by path, and null to the root', () => {
    const graph = exported(zodGraph());
    const world = projectWorld({
      graph,
      diagnostics: [
        { path: 'packages/zod/src/core.ts', code: 'source_parse_partial' },
        { path: 'packages/zod/src/v4/index.ts', code: 'source_parse_partial' },
        { path: 'packages/mini/index.ts', code: 'source_parse_partial' },
        { path: 'README.md', code: 'source_parse_partial' },
        { path: null, code: 'graph_edges_capped' },
      ],
    });

    const zod = world.islands.find((island) => island.label === 'zod');
    const mini = world.islands.find((island) => island.label === '@zod/mini');
    const root = world.islands.find((island) => island.kind === 'root');
    if (zod === undefined || mini === undefined || root === undefined) {
      throw new Error('missing islands');
    }

    expect(world.diagnosticsByIsland).toEqual(
      [
        { island: zod.key, count: 2 },
        { island: mini.key, count: 1 },
        { island: root.key, count: 2 },
      ].sort((left, right) => left.island.localeCompare(right.island)),
    );
  });

  it('is deterministic: the same graph always projects the same world', () => {
    const graph = exported(zodGraph());
    const first = projectWorld({ graph, diagnostics: [{ path: null, code: 'x' }] });
    const second = projectWorld({ graph, diagnostics: [{ path: null, code: 'x' }] });

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('caps islands at the limit and merges the rest into everything else', () => {
    const packages: Package[] = [pkg('', 'root')];
    const files: GraphEngineInputFile[] = [file('package.json', 'config')];
    for (let index = 0; index < WORLD_MAX_ISLANDS + 2; index += 1) {
      const path = `packages/p${String(index).padStart(2, '0')}`;
      packages.push(pkg(path, `pkg-${index}`));
      files.push(file(`${path}/index.ts`));
    }

    const graph = exported(
      buildGraph({
        repository: { owner: 'octo', name: 'many' },
        files,
        parsed: parsed(packages, []),
      }),
    );
    const world = projectWorld({ graph });

    expect(world.islands).toHaveLength(WORLD_MAX_ISLANDS);
    expect(world.truncated).toBe(true);
    expect(world.islands.at(-1)).toMatchObject({ key: 'other', kind: 'other', files: 4 });
  });

  it('reports no islands for an empty graph rather than inventing one', () => {
    const graph = exported(
      buildGraph({
        repository: { owner: 'octo', name: 'empty' },
        files: [],
        parsed: parsed([], []),
      }),
    );
    const world = projectWorld({ graph });

    expect(world.islands).toEqual([]);
    expect(world.bridges).toEqual([]);
  });

  it('accepts a graph whose edges carry only the attributes the projection reads', () => {
    const graph = exported(zodGraph());
    const minimal = {
      nodes: graph.nodes.flatMap((node) =>
        node.attributes === undefined
          ? []
          : [
              {
                key: node.key,
                attributes: {
                  kind: node.attributes.kind,
                  path: node.attributes.path,
                  label: node.attributes.label,
                },
              },
            ],
      ),
      edges: graph.edges.flatMap((edge) =>
        edge.attributes === undefined
          ? []
          : [
              {
                key: edge.key,
                source: edge.source,
                target: edge.target,
                attributes: { type: edge.attributes.type },
              },
            ],
      ),
    };

    expect(projectWorld({ graph: minimal }).islands).toHaveLength(9);
  });
});
