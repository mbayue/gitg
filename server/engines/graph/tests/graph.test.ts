import { describe, expect, it } from 'bun:test';
import { MultiDirectedGraph } from 'graphology';
import type { ParsedSnapshot } from '../../parser/index';
import {
  blastRadius,
  buildGraph,
  type GraphBuildInput,
  type GraphEngineInputFile,
  serializeGraph,
} from '../index';

function parsedSnapshot(overrides: Partial<ParsedSnapshot> = {}): ParsedSnapshot {
  return {
    importReferences: [],
    packages: [],
    dependencies: [],
    fileMetrics: [],
    diagnostics: [],
    truncated: false,
    ...overrides,
  };
}

const FILES: readonly GraphEngineInputFile[] = [
  { path: 'README.md', size: 12, fileClass: 'doc' },
  { path: 'src/index.ts', size: 20, fileClass: 'entry' },
  { path: 'src/lib/a.ts', size: 30, fileClass: 'source' },
  { path: 'src/lib/b.ts', size: 40, fileClass: 'source' },
];

const PARSED = parsedSnapshot({
  fileMetrics: [
    { path: 'src/lib/a.ts', loc: 10, importCount: 2, exportCount: 1, complexityScore: 3 },
    { path: 'src/lib/b.ts', loc: 5, importCount: 0, exportCount: 2, complexityScore: 1 },
  ],
});

function input(overrides: Partial<GraphBuildInput> = {}): GraphBuildInput {
  return {
    repository: { owner: 'octo', name: 'hello' },
    files: FILES,
    parsed: PARSED,
    ...overrides,
  };
}

function containsParentCounts(graph: MultiDirectedGraph): Map<string, number> {
  const counts = new Map<string, number>();
  graph.forEachEdge((_edge, attributes, source, target) => {
    if ((attributes as { type: string }).type !== 'contains') return;
    counts.set(target, (counts.get(target) ?? 0) + 1);
    void source;
  });
  return counts;
}

describe('graph engine containment tree', () => {
  it('creates one repo node and a single containment tree with typed keys', () => {
    const result = buildGraph(input());
    const { graph } = result;

    expect(graph.hasNode('repo:octo/hello')).toBe(true);
    expect(graph.hasNode('folder:src')).toBe(true);
    expect(graph.hasNode('folder:src/lib')).toBe(true);
    expect(graph.hasEdge('contains:repo:octo/hello\u0000folder:src')).toBe(true);
    expect(graph.hasEdge('contains:folder:src\u0000folder:src/lib')).toBe(true);
    expect(graph.hasEdge('contains:folder:src/lib\u0000file:src/lib/a.ts')).toBe(true);
    expect(graph.hasEdge('contains:repo:octo/hello\u0000file:README.md')).toBe(true);

    const parents = containsParentCounts(graph);
    for (const node of graph.nodes()) {
      if (node === 'repo:octo/hello') {
        expect(parents.has(node)).toBe(false);
        continue;
      }
      expect(parents.get(node)).toBe(1);
    }
  });

  it('carries file class, size and FileMetrics on file nodes', () => {
    const { graph } = buildGraph(input());

    const entry = graph.getNodeAttributes('file:src/index.ts');
    expect(entry.kind).toBe('file');
    expect(entry.fileClass).toBe('entry');
    expect(entry.size).toBe(20);

    const source = graph.getNodeAttributes('file:src/lib/a.ts');
    expect(source.metrics).toEqual({
      path: 'src/lib/a.ts',
      loc: 10,
      importCount: 2,
      exportCount: 1,
      complexityScore: 3,
    });
  });

  it('produces byte-identical serialized output for the same input', () => {
    const first = serializeGraph(buildGraph(input()));
    const second = serializeGraph(buildGraph(input()));

    expect(first).toBe(second);
  });

  it('serializes to graphology format that loads with Graph.from', () => {
    const serialized = serializeGraph(buildGraph(input()));
    const restored = MultiDirectedGraph.from(JSON.parse(serialized));

    expect(restored.order).toBe(7);
    expect(restored.hasNode('repo:octo/hello')).toBe(true);
    expect(restored.hasEdge('contains:folder:src/lib\u0000file:src/lib/a.ts')).toBe(true);
  });
});

describe('graph engine caps', () => {
  it('drops the lowest-priority files first and reports truncation', () => {
    const result = buildGraph(input({ limits: { maxNodes: 4 } }));

    expect(result.truncated).toBe(true);
    expect(result.omittedNodes).toBeGreaterThan(0);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain('graph_nodes_capped');
    expect(result.graph.hasNode('file:README.md')).toBe(false);
    expect(result.graph.hasNode('file:src/index.ts')).toBe(true);
    expect(result.graph.hasNode('folder:src')).toBe(true);
  });
});

describe('graph engine blast radius', () => {
  it('walks reversed imports edges from a seed file', () => {
    const { graph } = buildGraph(input());
    graph.addEdgeWithKey(
      'imports:file:src/lib/b.ts\u0000file:src/lib/a.ts',
      'file:src/lib/b.ts',
      'file:src/lib/a.ts',
      {
        type: 'imports',
        weight: 1,
        typeOnly: false,
      },
    );

    expect(blastRadius(graph, 'file:src/lib/a.ts')).toEqual([
      'file:src/lib/a.ts',
      'file:src/lib/b.ts',
    ]);
    expect(blastRadius(graph, 'file:src/lib/a.ts', { maxDepth: 0 })).toEqual(['file:src/lib/a.ts']);
  });
});
