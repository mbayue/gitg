import { describe, expect, it } from 'bun:test';
import { MultiDirectedGraph } from 'graphology';
import type { Dependency, ImportReference, Package, ParsedSnapshot } from '../../parser/index';
import {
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

function file(path: string, fileClass: GraphEngineInputFile['fileClass'] = 'source') {
  return { path, size: 10, fileClass };
}

function ref(
  fromPath: string,
  targetPath: string,
  overrides: Partial<ImportReference> = {},
): ImportReference {
  return {
    fromPath,
    specifier: targetPath,
    line: 1,
    typeOnly: false,
    resolution: { kind: 'file', targetPath },
    ...overrides,
  };
}

function pkg(rootPath: string, name: string): Package {
  return {
    ecosystem: 'npm',
    manager: 'npm',
    name,
    rootPath,
    manifestPath: `${rootPath}/package.json`,
  };
}

function dependency(packageRootPath: string, name: string): Dependency {
  return {
    ecosystem: 'npm',
    name,
    kind: 'prod',
    manifestPath: `${packageRootPath}/package.json`,
    packageRootPath,
  };
}

function build(overrides: Partial<GraphBuildInput>): ReturnType<typeof buildGraph> {
  return buildGraph({
    repository: { owner: 'octo', name: 'hello' },
    files: [],
    parsed: parsedSnapshot(),
    ...overrides,
  });
}

function containsParents(graph: MultiDirectedGraph): Map<string, number> {
  const counts = new Map<string, number>();
  graph.forEachEdge((_edge, attributes, _source, target) => {
    if ((attributes as { type: string }).type !== 'contains') return;
    counts.set(target, (counts.get(target) ?? 0) + 1);
  });
  return counts;
}

function assertSingleContainmentTree(result: ReturnType<typeof buildGraph>): void {
  const parents = containsParents(result.graph);
  for (const node of result.graph.nodes()) {
    if (node === 'repo:octo/hello') {
      expect(parents.has(node)).toBe(false);
      continue;
    }
    expect(parents.get(node)).toBe(1);
  }
}

/** Every edge endpoint is a live node; nodes are only removed by the node cap. */
function assertEdgesPointAtKeptNodes(result: ReturnType<typeof buildGraph>): void {
  result.graph.forEachEdge((edge, _attributes, source, target) => {
    expect(result.graph.hasNode(source)).toBe(true);
    expect(result.graph.hasNode(target)).toBe(true);
    void edge;
  });
}

describe('limit validation', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects maxNodes %p because it is not an integer of at least 1',
    (maxNodes) => {
      expect(() => build({ limits: { maxNodes } })).toThrow(/maxNodes.*integer/);
    },
  );

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects maxEdges %p because it is not an integer of at least 1',
    (maxEdges) => {
      expect(() => build({ limits: { maxEdges } })).toThrow(/maxEdges.*integer/);
    },
  );
});

describe('node cap', () => {
  it('drops low-priority files by class then path and removes emptied folders', () => {
    const files = [
      file('gen/x.bin', 'other'),
      file('gen/y.bin', 'other'),
      file('docs/a.md', 'doc'),
      file('docs/b.md', 'doc'),
      file('tests/a.test.ts', 'test'),
      file('tests/b.test.ts', 'test'),
      file('src/a.ts'),
      file('src/b.ts'),
      file('src/c.ts'),
      file('package.json', 'config'),
    ];
    const importReferences = [
      ref('tests/a.test.ts', 'src/a.ts'),
      ref('src/a.ts', 'src/b.ts'),
      ref('src/b.ts', 'src/c.ts'),
    ];

    const result = build({
      files,
      parsed: parsedSnapshot({ importReferences }),
      limits: { maxNodes: 8 },
    });
    const { graph } = result;

    expect(result.truncated).toBe(true);
    // 1 repo + 4 folders + 10 files = 15 nodes; 8 survive.
    expect(result.omittedNodes).toBe(7);
    expect(result.omittedEdges).toBe(0);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['graph_nodes_capped']);
    expect(result.diagnostics[0]?.path).toBeNull();

    // Generated/other first, then docs, then the greatest test path.
    expect(graph.hasNode('file:gen/x.bin')).toBe(false);
    expect(graph.hasNode('file:gen/y.bin')).toBe(false);
    expect(graph.hasNode('folder:gen')).toBe(false);
    expect(graph.hasNode('file:docs/a.md')).toBe(false);
    expect(graph.hasNode('file:docs/b.md')).toBe(false);
    expect(graph.hasNode('folder:docs')).toBe(false);
    expect(graph.hasNode('file:tests/b.test.ts')).toBe(false);
    expect(graph.hasNode('file:tests/a.test.ts')).toBe(true);
    expect(graph.hasNode('folder:tests')).toBe(true);
    expect(graph.hasNode('file:src/a.ts')).toBe(true);
    expect(graph.hasNode('file:src/b.ts')).toBe(true);
    expect(graph.hasNode('file:src/c.ts')).toBe(true);
    expect(graph.hasNode('file:package.json')).toBe(true);

    expect(graph.order).toBe(8);
    assertSingleContainmentTree(result);
    assertEdgesPointAtKeptNodes(result);

    expect(graph.getAttribute('truncated')).toBe(true);
    expect(graph.getAttribute('omittedNodes')).toBe(7);
    expect(graph.getAttribute('omittedEdges')).toBe(0);

    const again = build({
      files,
      parsed: parsedSnapshot({ importReferences }),
      limits: { maxNodes: 8 },
    });
    expect(serializeGraph(again)).toBe(serializeGraph(result));
  });

  it('keeps the highest-priority files in path order', () => {
    const files = [
      file('src/j.ts'),
      file('src/a.ts'),
      file('src/d.md', 'doc'),
      file('src/e.md', 'doc'),
      file('src/f.md', 'doc'),
      file('src/g.md', 'doc'),
      file('src/h.md', 'doc'),
      file('src/i.md', 'doc'),
    ];

    // 1 repo + 1 folder + 8 files = 10 nodes; keep 6 files.
    const result = build({ files, limits: { maxNodes: 8 } });
    const kept = result.graph
      .nodes()
      .filter((node) => result.graph.getNodeAttribute(node, 'kind') === 'file')
      .sort();

    // Source beats docs regardless of the lexicographic order: both source
    // files survive, then the four lowest doc paths fill the remaining budget.
    expect(kept).toEqual([
      'file:src/a.ts',
      'file:src/d.md',
      'file:src/e.md',
      'file:src/f.md',
      'file:src/g.md',
      'file:src/j.ts',
    ]);
  });
});

describe('edge cap', () => {
  const files = [
    file('src/a.ts'),
    file('src/b.ts'),
    file('src/c.ts'),
    file('src/d.ts'),
    file('src/e.ts'),
    file('src/f.ts'),
  ];
  const importReferences = [
    ...Array.from({ length: 5 }, (_, index) => ref('src/a.ts', 'src/b.ts', { line: index + 1 })),
    ...Array.from({ length: 3 }, (_, index) => ref('src/a.ts', 'src/c.ts', { line: index + 1 })),
    ...Array.from({ length: 3 }, (_, index) => ref('src/b.ts', 'src/c.ts', { line: index + 1 })),
    ref('src/c.ts', 'src/d.ts'),
    ...Array.from({ length: 2 }, (_, index) => ref('src/d.ts', 'src/e.ts', { line: index + 1 })),
  ];

  it('keeps the heaviest edges, breaks ties by key, and keeps containment complete', () => {
    // 1 repo + 1 folder + 6 files = 8 nodes => 7 contains edges.
    // maxEdges 9 leaves a budget of 2 imports.
    const result = build({
      files,
      parsed: parsedSnapshot({ importReferences }),
      limits: { maxNodes: 8, maxEdges: 9 },
    });
    const { graph } = result;

    expect(result.truncated).toBe(true);
    expect(result.omittedEdges).toBe(3);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['graph_edges_capped']);

    const keptImports = [
      'imports:file:src/a.ts\u0000file:src/b.ts',
      'imports:file:src/a.ts\u0000file:src/c.ts',
    ];
    for (const key of keptImports) expect(graph.hasEdge(key)).toBe(true);

    // Equal-weight tie: a\u0000c keeps over b\u0000c because its key sorts first.
    expect(graph.hasEdge('imports:file:src/b.ts\u0000file:src/c.ts')).toBe(false);
    // Lighter single-reference edges fall below the budget.
    expect(graph.hasEdge('imports:file:src/c.ts\u0000file:src/d.ts')).toBe(false);
    expect(graph.hasEdge('imports:file:src/d.ts\u0000file:src/e.ts')).toBe(false);

    expect(graph.size).toBe(9);
    assertSingleContainmentTree(result);
    assertEdgesPointAtKeptNodes(result);

    expect(graph.getAttribute('truncated')).toBe(true);
    expect(graph.getAttribute('omittedEdges')).toBe(3);
    expect(graph.getAttribute('omittedNodes')).toBe(0);
  });

  it('serializes a capped graph byte-identically across runs', () => {
    const input: GraphBuildInput = {
      repository: { owner: 'octo', name: 'hello' },
      files,
      parsed: parsedSnapshot({ importReferences }),
      limits: { maxNodes: 8, maxEdges: 9 },
    };

    const first = serializeGraph(buildGraph(input));
    const second = serializeGraph(buildGraph(input));

    expect(first).toBe(second);
    const restored = MultiDirectedGraph.from(JSON.parse(first));
    expect(restored.getAttribute('truncated')).toBe(true);
    expect(restored.size).toBe(9);
  });

  it('rejects a maxEdges below the containment bound', () => {
    const packages = ['a', 'b', 'c', 'd'].map((name) => pkg(`packages/${name}`, name));
    const files = packages.map((entry) => file(`${entry.rootPath}/package.json`, 'config'));

    expect(() =>
      build({
        files,
        parsed: parsedSnapshot({ packages }),
        limits: { maxEdges: 5 },
      }),
    ).toThrow(/maxEdges/);
  });

  it('caps depends_on edges to the budget left after the containment tree', () => {
    const names = ['a', 'b', 'c', 'd'];
    const packages = names.map((name) => pkg(`packages/${name}`, name));
    const files = packages.map((entry) => file(`${entry.rootPath}/package.json`, 'config'));
    const dependencies: Dependency[] = [];
    for (const source of names) {
      for (const target of names) {
        if (source !== target) dependencies.push(dependency(`packages/${source}`, target));
      }
    }

    // 1 repo + 5 directories + 4 manifests = 10 nodes => 9 contains edges.
    // maxEdges 11 leaves a budget of 2 of the 12 depends_on edges.
    const input: GraphBuildInput = {
      repository: { owner: 'octo', name: 'mono' },
      files,
      parsed: parsedSnapshot({ packages, dependencies }),
      limits: { maxNodes: 10, maxEdges: 11 },
    };
    const result = buildGraph(input);
    const { graph } = result;

    expect(result.truncated).toBe(true);
    expect(result.omittedEdges).toBe(10);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['graph_edges_capped']);
    expect(graph.size).toBe(11);

    const dependsOn = graph
      .edges()
      .filter((edge) => graph.getEdgeAttribute(edge, 'type') === 'depends_on')
      .sort();
    expect(dependsOn).toEqual([
      'depends_on:package:packages/a\u0000package:packages/b',
      'depends_on:package:packages/a\u0000package:packages/c',
    ]);
    expect(graph.getAttribute('omittedEdges')).toBe(10);
    expect(serializeGraph(buildGraph(input))).toBe(serializeGraph(result));
  });
});

describe('caps under the limits', () => {
  it('drops nothing and leaves truncated false', () => {
    const result = build({
      files: [file('src/a.ts'), file('src/b.ts', 'doc')],
      parsed: parsedSnapshot({ importReferences: [ref('src/a.ts', 'src/b.ts')] }),
    });

    expect(result.truncated).toBe(false);
    expect(result.omittedNodes).toBe(0);
    expect(result.omittedEdges).toBe(0);
    expect(result.diagnostics).toEqual([]);
    expect(result.graph.getAttribute('truncated')).toBe(false);
    expect(result.graph.getAttribute('omittedNodes')).toBe(0);
    expect(result.graph.getAttribute('omittedEdges')).toBe(0);
  });
});

describe('cap wall-clock guard', () => {
  function attackerSizedInput(): GraphBuildInput {
    const fileCount = 20_000;
    const directoryCount = 200;
    const files: GraphEngineInputFile[] = [];
    const importReferences: ImportReference[] = [];

    for (let index = 0; index < fileCount; index += 1) {
      const directory = `pkg${index % directoryCount}`;
      files.push({ path: `${directory}/file${index}.ts`, size: 10, fileClass: 'source' });
    }
    for (let index = 0; index < fileCount; index += 1) {
      const sourceDir = `pkg${index % directoryCount}`;
      for (let offset = 1; offset <= 3; offset += 1) {
        const target = (index + offset) % fileCount;
        const targetDir = `pkg${target % directoryCount}`;
        importReferences.push(
          ref(`${sourceDir}/file${index}.ts`, `${targetDir}/file${target}.ts`, {
            line: offset,
          }),
        );
      }
    }

    return {
      repository: { owner: 'octo', name: 'huge' },
      files,
      parsed: parsedSnapshot({ importReferences }),
      limits: { maxNodes: 6_000, maxEdges: 8_000 },
    };
  }

  it('applies both caps in near-linear time over attacker-sized sets', () => {
    // 20k files / 60k import references. A nested scan over two attacker-sized
    // sets would take minutes (the old node cap took ~2 minutes); linear or
    // n-log-n passes near 300 ms, so 1.5 s leaves 5x headroom.
    const input = attackerSizedInput();
    const startedAt = performance.now();
    const result = buildGraph(input);
    const elapsedMs = performance.now() - startedAt;

    expect(result.truncated).toBe(true);
    expect(result.graph.order).toBeLessThanOrEqual(6_000);
    expect(result.graph.size).toBeLessThanOrEqual(8_000);
    expect(elapsedMs).toBeLessThan(1_500);
  }, 30_000);
});
