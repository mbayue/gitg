import { describe, expect, it } from 'bun:test';
import type { StoredGraphBody } from '@/api/contracts';
import {
  buildReverseImportIndex,
  computeBlastRadius,
  parseGraphBody,
  traceShortestPaths,
} from '@/modules/graph';
import { node } from './graph-fixture';

type StoredEdge = StoredGraphBody['graph']['edges'][number];

function imports(source: string, target: string, key = `imp:${source}>${target}`): StoredEdge {
  return { key, source, target, attributes: { type: 'imports' } };
}

function contains(source: string, target: string): StoredEdge {
  return { key: `cnt:${source}>${target}`, source, target, attributes: { type: 'contains' } };
}

function makeGraph(
  nodes: StoredGraphBody['graph']['nodes'],
  edges: StoredGraphBody['graph']['edges'],
) {
  return parseGraphBody({
    analysisId: '11111111-2222-4333-8444-555555555555',
    sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
    truncated: false,
    graph: { options: {}, attributes: {}, nodes, edges },
  });
}

// Diamond graph:
//   app.ts -> midA.ts -> core.ts
//   app.ts -> midB.ts -> core.ts
//   leaf.ts -> app.ts
//   core.ts -> util.ts
const diamond = makeGraph(
  [
    node('util', 'file', 'src/util.ts', {
      fileClass: 'source',
      community: 0,
      importsIn: 1,
      importsOut: 0,
    }),
    node('core', 'file', 'src/core.ts', {
      fileClass: 'source',
      community: 0,
      importsIn: 2,
      importsOut: 1,
    }),
    node('midA', 'file', 'src/midA.ts', {
      fileClass: 'source',
      community: 1,
      importsIn: 1,
      importsOut: 1,
    }),
    node('midB', 'file', 'src/midB.ts', {
      fileClass: 'source',
      community: 1,
      importsIn: 1,
      importsOut: 1,
    }),
    node('app', 'file', 'src/app.ts', {
      fileClass: 'source',
      community: 2,
      importsIn: 1,
      importsOut: 2,
    }),
    node('leaf', 'file', 'src/leaf.ts', {
      fileClass: 'source',
      community: 2,
      importsIn: 0,
      importsOut: 1,
    }),
  ],
  [
    imports('core', 'util', 'e-core-util'),
    imports('midA', 'core', 'e-midA-core'),
    imports('midB', 'core', 'e-midB-core'),
    imports('app', 'midA', 'e-app-midA'),
    imports('app', 'midB', 'e-app-midB'),
    imports('leaf', 'app', 'e-leaf-app'),
  ],
);

describe('computeBlastRadius and traceShortestPaths', () => {
  it('computes hop groups and the deepest dependent', () => {
    const analysis = computeBlastRadius(diamond, 'core');

    expect(analysis.maxDepth).toBe(3);
    expect(analysis.hopGroups.map((group) => [group.hop, group.nodes.map((n) => n.key)])).toEqual([
      [1, ['midA', 'midB']],
      [2, ['app']],
      [3, ['leaf']],
    ]);
    expect(analysis.deepestNode?.key).toBe('leaf');
  });

  it('enumerates multiple equal-length shortest chains', () => {
    const analysis = computeBlastRadius(diamond, 'core');
    const chains = traceShortestPaths(diamond, analysis, 'leaf', 6);

    expect(chains).toEqual([
      ['core', 'midA', 'app', 'leaf'],
      ['core', 'midB', 'app', 'leaf'],
    ]);
  });

  it('resolves containment-ancestor imports cleanly in chains', () => {
    const monorepo = makeGraph(
      [
        node('pkg-ui', 'package', 'packages/ui'),
        node('ui-index', 'file', 'packages/ui/index.ts'),
        node('app-main', 'file', 'packages/app/main.ts'),
        node('app-page', 'file', 'packages/app/page.ts'),
      ],
      [
        contains('pkg-ui', 'ui-index'),
        imports('app-main', 'pkg-ui', 'e-app-pkg-ui'),
        imports('app-page', 'app-main', 'e-page-main'),
      ],
    );

    const analysis = computeBlastRadius(monorepo, 'ui-index');
    expect(analysis.depths.get('app-main')).toBe(1);
    expect(analysis.depths.get('app-page')).toBe(2);

    const chains = traceShortestPaths(monorepo, analysis, 'app-page', 4);
    expect(chains).toEqual([['ui-index', 'app-main', 'app-page']]);
  });

  it('keeps a route from every changed file of an imported package', () => {
    const monorepo = makeGraph(
      [
        node('pkg-ui', 'package', 'packages/ui'),
        node('button', 'file', 'packages/ui/button.ts'),
        node('input', 'file', 'packages/ui/input.ts'),
        node('app-main', 'file', 'packages/app/main.ts'),
      ],
      [
        contains('pkg-ui', 'button'),
        contains('pkg-ui', 'input'),
        imports('app-main', 'pkg-ui', 'e-app-pkg-ui'),
      ],
    );

    const analysis = computeBlastRadius(monorepo, ['button', 'input']);
    expect(analysis.depths.get('app-main')).toBe(1);
    expect(traceShortestPaths(monorepo, analysis, 'app-main', 6)).toEqual([
      ['button', 'app-main'],
      ['input', 'app-main'],
    ]);
  });

  it('traces chains deeper than 600 hops', () => {
    const hopCount = 650;
    const chainNodes = Array.from({ length: hopCount + 1 }, (_, i) =>
      node(`f${i}`, 'file', `src/f${i}.ts`),
    );
    const chainEdges = Array.from({ length: hopCount }, (_, i) =>
      imports(`f${i + 1}`, `f${i}`, `e-${i}`),
    );
    const deep = makeGraph(chainNodes, chainEdges);

    const analysis = computeBlastRadius(deep, 'f0');
    const chains = traceShortestPaths(deep, analysis, `f${hopCount}`, 6);
    expect(chains).toHaveLength(1);
    expect(chains[0]).toHaveLength(hopCount + 1);
    expect(chains[0]?.[0]).toBe('f0');
    expect(chains[0]?.[hopCount]).toBe(`f${hopCount}`);
  });

  it('computes high-fan-in and deep-ancestor blast radius in bounded time', () => {
    const nodes: StoredGraphBody['graph']['nodes'] = [
      node('hub', 'file', 'src/hub.ts'),
      node('pkg-consumer', 'file', 'src/consumer.ts'),
      ...Array.from({ length: 400 }, (_, i) => node(`dir${i}`, 'folder', `d/${i}`)),
      ...Array.from({ length: 2000 }, (_, i) => node(`leaf${i}`, 'file', `d/leaf${i}.ts`)),
    ];
    const edges: StoredEdge[] = [
      contains('dir399', 'hub'),
      imports('pkg-consumer', 'dir0', 'imp-dir0'),
    ];
    for (let i = 0; i < 399; i += 1) {
      edges.push(contains(`dir${i}`, `dir${i + 1}`));
    }
    for (let i = 0; i < 2000; i += 1) {
      edges.push(contains('dir399', `leaf${i}`));
      edges.push(imports(`leaf${i}`, 'hub', `imp-hub-${i}`));
      // Duplicate reverse-import edge to verify O(1) deduplication.
      edges.push(imports(`leaf${i}`, 'hub', `imp-hub-dup-${i}`));
    }
    const large = makeGraph(nodes, edges);

    const start = performance.now();
    const index = buildReverseImportIndex(large);
    const analysis = computeBlastRadius(large, 'hub', Number.POSITIVE_INFINITY, index);
    const elapsed = performance.now() - start;

    expect(index.hasNonFileImportTargets).toBe(true);
    expect(analysis.hopGroups[0]?.nodes).toHaveLength(2001);
    expect(elapsed).toBeLessThan(250);
  });
});
