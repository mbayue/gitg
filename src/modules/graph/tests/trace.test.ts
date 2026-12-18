import { describe, expect, it } from 'bun:test';
import type { StoredGraphBody } from '@/api/contracts';
import {
  computeBlastRadius,
  defaultGraphFilter,
  parseGraphBody,
  traceShortestPaths,
} from '@/modules/graph';
import {
  buildReverseImportIndex,
  computeGraphVisualState,
  computeLayeredCoordinates,
  isEdgeInScope,
  resolveTraceHighlights,
} from '../trace';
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
  it('computes direct vs transitive counts, hop groups, and deepest dependent', () => {
    const analysis = computeBlastRadius(diamond, 'core');

    expect(analysis.directCount).toBe(2);
    expect(analysis.transitiveCount).toBe(2);
    expect(analysis.maxDepth).toBe(3);
    expect(analysis.hopGroups.map((group) => [group.hop, group.nodes.map((n) => n.key)])).toEqual([
      [1, ['midA', 'midB']],
      [2, ['app']],
      [3, ['leaf']],
    ]);
    expect(analysis.deepestNode?.key).toBe('leaf');
  });

  it('enumerates multiple equal-length shortest chains and separates primary vs alternate edges', () => {
    const analysis = computeBlastRadius(diamond, 'core');
    const chains = traceShortestPaths(diamond, analysis, 'leaf', 6);

    expect(chains).toEqual([
      ['core', 'midA', 'app', 'leaf'],
      ['core', 'midB', 'app', 'leaf'],
    ]);

    const first = resolveTraceHighlights(diamond, chains, 0);
    expect(first.activeChain).toEqual(['core', 'midA', 'app', 'leaf']);
    expect([...first.primaryEdges].sort()).toEqual(['e-app-midA', 'e-leaf-app', 'e-midA-core']);
    expect([...first.altEdges].sort()).toEqual(['e-app-midB', 'e-midB-core']);
    expect(first.altNodes.has('midB')).toBe(true);
    expect(first.stepByNode.get('core')).toBe(0);
    expect(first.stepByNode.get('leaf')).toBe(3);

    const second = resolveTraceHighlights(diamond, chains, 1);
    expect(second.activeChain).toEqual(['core', 'midB', 'app', 'leaf']);
    expect([...second.primaryEdges].sort()).toEqual(['e-app-midB', 'e-leaf-app', 'e-midB-core']);
    expect([...second.altEdges].sort()).toEqual(['e-app-midA', 'e-midA-core']);
  });

  it('resolves containment-ancestor imports cleanly in chains and highlights', () => {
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

    const trace = resolveTraceHighlights(monorepo, chains, 0);
    expect([...trace.primaryEdges].sort()).toEqual(['e-app-pkg-ui', 'e-page-main']);
    expect(trace.ancestorNodes.has('pkg-ui')).toBe(true);

    const visual = computeGraphVisualState(monorepo, {
      scope: 'impact',
      selectedNodeId: 'ui-index',
      hoveredNodeId: null,
      focusedIds: [],
      blastAnalysis: analysis,
      trace,
    });
    expect(isEdgeInScope(imports('app-main', 'pkg-ui', 'e-app-pkg-ui'), visual.scopeNodes)).toBe(
      true,
    );
  });

  it('traces chains deeper than 600 hops and normalizes non-finite or fractional activeIndex', () => {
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

    const diamondAnalysis = computeBlastRadius(diamond, 'core');
    const diamondChains = traceShortestPaths(diamond, diamondAnalysis, 'leaf', 6);
    expect(resolveTraceHighlights(diamond, diamondChains, Number.NaN).activeChain).toEqual(
      diamondChains[0] ?? null,
    );
    expect(resolveTraceHighlights(diamond, diamondChains, 1.9).activeChain).toEqual(
      diamondChains[1] ?? null,
    );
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
    expect(analysis.directCount).toBe(2001);
    expect(elapsed).toBeLessThan(250);
  });
});

describe('computeLayeredCoordinates', () => {
  it('places hop columns strictly left-to-right with finite coordinates', () => {
    const analysis = computeBlastRadius(diamond, 'core');
    const layered = computeLayeredCoordinates(diamond, analysis, defaultGraphFilter());

    expect(layered.columns.map((col) => [col.hop, col.label, col.count])).toEqual([
      [0, 'Selected', 1],
      [1, '1 hop', 2],
      [2, '2 hops', 1],
      [3, '3 hops', 1],
    ]);

    const x0 = layered.coordinates.get('core')?.x ?? 0;
    const x1 = layered.coordinates.get('midA')?.x ?? 0;
    const x2 = layered.coordinates.get('app')?.x ?? 0;
    const x3 = layered.coordinates.get('leaf')?.x ?? 0;
    expect(x0).toBeLessThan(x1);
    expect(x1).toBeLessThan(x2);
    expect(x2).toBeLessThan(x3);
  });
});

describe('computeGraphVisualState', () => {
  it('splits outgoing imports from incoming dependents on selection', () => {
    const emptyTrace = resolveTraceHighlights(diamond, [], 0);
    const state = computeGraphVisualState(diamond, {
      scope: 'all',
      selectedNodeId: 'core',
      hoveredNodeId: null,
      focusedIds: [],
      blastAnalysis: null,
      trace: emptyTrace,
    });

    expect(state.active).toBe(true);
    expect([...state.outgoingEdges]).toEqual(['e-core-util']);
    expect([...state.incomingEdges].sort()).toEqual(['e-midA-core', 'e-midB-core']);
    expect([...state.outgoingNodes]).toEqual(['util']);
    expect([...state.incomingNodes].sort()).toEqual(['midA', 'midB']);
    expect(state.litNodes.has('util')).toBe(true);
    expect(state.litNodes.has('midA')).toBe(true);
    expect(state.litNodes.has('leaf')).toBe(false);
  });

  it('isolates neighborhood in near scope and blast radius in impact scope', () => {
    const analysis = computeBlastRadius(diamond, 'core');
    const emptyTrace = resolveTraceHighlights(diamond, [], 0);

    const near = computeGraphVisualState(diamond, {
      scope: 'near',
      selectedNodeId: 'core',
      hoveredNodeId: null,
      focusedIds: [],
      blastAnalysis: analysis,
      trace: emptyTrace,
    });
    expect([...(near.scopeNodes ?? [])].sort()).toEqual(['core', 'midA', 'midB', 'util']);

    const impact = computeGraphVisualState(diamond, {
      scope: 'impact',
      selectedNodeId: 'core',
      hoveredNodeId: null,
      focusedIds: [],
      blastAnalysis: analysis,
      trace: emptyTrace,
    });
    expect([...(impact.scopeNodes ?? [])].sort()).toEqual(['app', 'core', 'leaf', 'midA', 'midB']);
    expect(impact.stepDownEdges.has('e-midA-core')).toBe(true);
    expect(impact.stepDownEdges.has('e-leaf-app')).toBe(true);
  });
});
