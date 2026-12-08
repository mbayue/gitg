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

function pkg(
  rootPath: string,
  manifestPath: string,
  name?: string,
  ecosystem: Package['ecosystem'] = 'npm',
): Package {
  return {
    ecosystem,
    manager: ecosystem === 'pip' ? 'pip' : 'npm',
    ...(name === undefined ? {} : { name }),
    rootPath,
    manifestPath,
  };
}

function ref(
  fromPath: string,
  resolution: ImportReference['resolution'],
  overrides: Partial<ImportReference> = {},
): ImportReference {
  return {
    fromPath,
    specifier: 'specifier',
    line: 1,
    typeOnly: false,
    resolution,
    ...overrides,
  };
}

function dependency(
  packageRootPath: string,
  name: string,
  kind: Dependency['kind'],
  ecosystem: Dependency['ecosystem'] = 'npm',
): Dependency {
  return {
    ecosystem,
    name,
    kind,
    manifestPath: `${packageRootPath === '' ? '' : `${packageRootPath}/`}package.json`,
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

function importsEdge(result: ReturnType<typeof buildGraph>, source: string, target: string) {
  return result.graph.getEdgeAttributes(`imports:${source}\u0000${target}`);
}

function containsParents(graph: MultiDirectedGraph): Map<string, number> {
  const counts = new Map<string, number>();
  graph.forEachEdge((_edge, attributes, _source, target) => {
    if ((attributes as { type: string }).type !== 'contains') return;
    counts.set(target, (counts.get(target) ?? 0) + 1);
  });
  return counts;
}

describe('package nodes replace folder nodes in the containment tree', () => {
  const files = [
    file('package.json', 'config'),
    file('packages/core/package.json', 'config'),
    file('packages/core/src/index.ts'),
    file('packages/ui/package.json', 'config'),
    file('packages/ui/src/App.tsx', 'entry'),
  ];
  const packages = [
    pkg('', 'package.json', 'root'),
    pkg('packages/core', 'packages/core/package.json', '@acme/core'),
    pkg('packages/ui', 'packages/ui/package.json', '@acme/ui'),
  ];

  it('turns each workspace member directory into one package node', () => {
    const { graph } = build({
      files,
      parsed: parsedSnapshot({ packages }),
    });

    expect(graph.getNodeAttribute('package:packages/core', 'kind')).toBe('package');
    expect(graph.getNodeAttribute('package:packages/ui', 'kind')).toBe('package');
    expect(graph.hasNode('folder:packages/core')).toBe(false);
    expect(graph.hasNode('folder:packages/ui')).toBe(false);

    expect(graph.hasEdge('contains:folder:packages\u0000package:packages/core')).toBe(true);
    expect(graph.hasEdge('contains:package:packages/core\u0000folder:packages/core/src')).toBe(
      true,
    );
    expect(
      graph.hasEdge('contains:package:packages/core\u0000file:packages/core/package.json'),
    ).toBe(true);
  });

  it('lists the packages of a node and keeps root packages on the repo node', () => {
    const { graph } = build({
      files,
      parsed: parsedSnapshot({ packages }),
    });

    expect(graph.getNodeAttributes('package:packages/core').packages).toEqual([
      {
        ecosystem: 'npm',
        manager: 'npm',
        name: '@acme/core',
        manifestPath: 'packages/core/package.json',
      },
    ]);
    expect(graph.getNodeAttributes('repo:octo/hello').packages).toEqual([
      { ecosystem: 'npm', manager: 'npm', name: 'root', manifestPath: 'package.json' },
    ]);
  });

  it('gives every non-root node exactly one contains parent', () => {
    const { graph } = build({
      files,
      parsed: parsedSnapshot({ packages }),
    });

    const parents = containsParents(graph);
    for (const node of graph.nodes()) {
      if (node === 'repo:octo/hello') {
        expect(parents.has(node)).toBe(false);
        continue;
      }
      expect(parents.get(node)).toBe(1);
    }
  });

  it('merges several ecosystems in one directory into a single package node', () => {
    const { graph } = build({
      files: [
        file('services/api/package.json', 'config'),
        file('services/api/pyproject.toml', 'config'),
        file('services/api/main.py'),
      ],
      parsed: parsedSnapshot({
        packages: [
          pkg('services/api', 'services/api/package.json', 'api'),
          pkg('services/api', 'services/api/pyproject.toml', 'api-python', 'pip'),
        ],
      }),
    });

    const node = graph.getNodeAttributes('package:services/api');
    expect(node.kind).toBe('package');
    expect(node.packages).toEqual([
      {
        ecosystem: 'npm',
        manager: 'npm',
        name: 'api',
        manifestPath: 'services/api/package.json',
      },
      {
        ecosystem: 'pip',
        manager: 'pip',
        name: 'api-python',
        manifestPath: 'services/api/pyproject.toml',
      },
    ]);
    expect(graph.hasNode('folder:services/api')).toBe(false);
  });
});

describe('imports edges', () => {
  it('maps each resolution kind to the right node and skips external and unresolved', () => {
    const files = [
      file('src/a.ts'),
      file('src/b.ts'),
      file('cmd/server/main.go'),
      file('internal/handler/handler.go'),
      file('internal/handler/root.go'),
      file('src/main/java/com/example/App.java'),
      file('src/main/java/com/example/util/Helper.java'),
      file('packages/app/package.json', 'config'),
      file('packages/app/src/index.ts'),
      file('packages/core/package.json', 'config'),
      file('packages/core/src/index.ts'),
    ];
    const importReferences = [
      // TypeScript: file resolution.
      ref('src/a.ts', { kind: 'file', targetPath: 'src/b.ts' }),
      // TypeScript: bare package falls outside the repository.
      ref('src/a.ts', { kind: 'external', packageName: 'react' }),
      ref('src/a.ts', { kind: 'unresolved' }),
      // Go: a directory import points at the folder node.
      ref('cmd/server/main.go', {
        kind: 'directory',
        targetPath: 'internal/handler',
      }),
      // Java wildcard: a package directory points at the folder node.
      ref('src/main/java/com/example/App.java', {
        kind: 'directory',
        targetPath: 'src/main/java/com/example/util',
      }),
      // Workspace: resolves to the entry file when it exists.
      ref('packages/app/src/index.ts', {
        kind: 'workspace',
        packageRootPath: 'packages/core',
        targetPath: 'packages/core/src/index.ts',
      }),
      // Workspace: falls back to the package node without a target file.
      ref('packages/app/src/index.ts', {
        kind: 'workspace',
        packageRootPath: 'packages/core',
      }),
      // Self-import: never becomes an edge.
      ref('packages/app/src/index.ts', {
        kind: 'file',
        targetPath: 'packages/app/src/index.ts',
      }),
    ];

    const result = build({
      files,
      parsed: parsedSnapshot({
        packages: [
          pkg('packages/app', 'packages/app/package.json', '@acme/app'),
          pkg('packages/core', 'packages/core/package.json', '@acme/core'),
        ],
        importReferences,
      }),
    });
    const { graph } = result;

    expect(graph.hasEdge('imports:file:src/a.ts\u0000file:src/b.ts')).toBe(true);
    expect(graph.hasEdge('imports:file:cmd/server/main.go\u0000folder:internal/handler')).toBe(
      true,
    );
    expect(
      graph.hasEdge(
        'imports:file:src/main/java/com/example/App.java\u0000folder:src/main/java/com/example/util',
      ),
    ).toBe(true);
    expect(
      graph.hasEdge('imports:file:packages/app/src/index.ts\u0000file:packages/core/src/index.ts'),
    ).toBe(true);
    expect(graph.hasEdge('imports:file:packages/app/src/index.ts\u0000package:packages/core')).toBe(
      true,
    );
    expect(
      graph.hasEdge('imports:file:packages/app/src/index.ts\u0000file:packages/app/src/index.ts'),
    ).toBe(false);

    const source = graph.getNodeAttributes('file:src/a.ts');
    expect(source.externalImports).toBe(1);
    expect(source.unresolvedImports).toBe(1);
  });

  it('keeps distinct edges whose paths make the old arrow-separated keys collide', () => {
    const files = [file('a'), file('a->file:b'), file('b->file:c'), file('c')];
    const importReferences = [
      // Both would serialise as `imports:file:a->file:b->file:c` with `->`.
      ref('a->file:b', { kind: 'file', targetPath: 'c' }),
      ref('a', { kind: 'file', targetPath: 'b->file:c' }),
    ];

    const result = build({
      files,
      parsed: parsedSnapshot({ importReferences }),
    });

    expect(result.graph.hasEdge('imports:file:a->file:b\u0000file:c')).toBe(true);
    expect(result.graph.hasEdge('imports:file:a\u0000file:b->file:c')).toBe(true);

    const imports = result.graph
      .edges()
      .filter((edge) => result.graph.getEdgeAttribute(edge, 'type') === 'imports')
      .sort();
    expect(imports).toEqual([
      'imports:file:a\u0000file:b->file:c',
      'imports:file:a->file:b\u0000file:c',
    ]);
  });

  it('aggregates references into one edge with a weight and an all-type-only flag', () => {
    const importReferences = [
      ref('src/a.ts', { kind: 'file', targetPath: 'src/b.ts' }, { typeOnly: true, line: 1 }),
      ref('src/a.ts', { kind: 'file', targetPath: 'src/b.ts' }, { typeOnly: true, line: 2 }),
      ref('src/a.ts', { kind: 'file', targetPath: 'src/b.ts' }, { typeOnly: false, line: 3 }),
      ref('src/a.ts', { kind: 'file', targetPath: 'src/c.ts' }, { typeOnly: true, line: 4 }),
      ref('src/a.ts', { kind: 'file', targetPath: 'src/c.ts' }, { typeOnly: true, line: 5 }),
    ];

    const result = build({
      files: [file('src/a.ts'), file('src/b.ts'), file('src/c.ts')],
      parsed: parsedSnapshot({ importReferences }),
    });

    expect(importsEdge(result, 'file:src/a.ts', 'file:src/b.ts')).toEqual({
      type: 'imports',
      weight: 3,
      typeOnly: false,
    });
    expect(importsEdge(result, 'file:src/a.ts', 'file:src/c.ts')).toEqual({
      type: 'imports',
      weight: 2,
      typeOnly: true,
    });

    let importCount = 0;
    result.graph.forEachEdge((_edge, attributes) => {
      if (attributes.type === 'imports') importCount += 1;
    });
    expect(importCount).toBe(2);
  });
});

describe('depends_on edges', () => {
  it('links workspace packages by dependency name without external or self edges', () => {
    const files = [
      file('packages/app/package.json', 'config'),
      file('packages/app/src/index.ts'),
      file('packages/core/package.json', 'config'),
      file('packages/core/src/index.ts'),
    ];
    const packages = [
      pkg('packages/app', 'packages/app/package.json', '@acme/app'),
      pkg('packages/core', 'packages/core/package.json', '@acme/core'),
    ];
    const dependencies = [
      dependency('packages/app', '@acme/core', 'prod'),
      dependency('packages/app', '@acme/core', 'dev'),
      dependency('packages/app', 'react', 'prod'),
      dependency('packages/app', '@acme/app', 'prod'),
    ];

    const result = build({
      files,
      parsed: parsedSnapshot({ packages, dependencies }),
    });

    expect(result.graph.hasEdge('depends_on:package:packages/app\u0000package:packages/core')).toBe(
      true,
    );
    expect(result.graph.hasEdge('depends_on:package:packages/app\u0000repo:octo/hello')).toBe(
      false,
    );

    let dependsOn = 0;
    result.graph.forEachEdge((_edge, attributes) => {
      if (attributes.type === 'depends_on') dependsOn += 1;
    });
    expect(dependsOn).toBe(1);
  });

  it('links a renamed Cargo dependency by its recorded package name', () => {
    const result = build({
      files: [
        file('crates/a/Cargo.toml', 'config'),
        file('crates/a/src/lib.rs'),
        file('crates/b/Cargo.toml', 'config'),
        file('crates/b/src/lib.rs'),
      ],
      parsed: parsedSnapshot({
        packages: [
          pkg('crates/a', 'crates/a/Cargo.toml', 'a-crate', 'cargo'),
          pkg('crates/b', 'crates/b/Cargo.toml', 'b-crate', 'cargo'),
        ],
        // The parser records `alias = { package = "b-crate" }` as `b-crate`.
        dependencies: [dependency('crates/a', 'b-crate', 'prod', 'cargo')],
      }),
    });

    expect(result.graph.hasEdge('depends_on:package:crates/a\u0000package:crates/b')).toBe(true);
  });

  it('never links a package to a dependency name in another ecosystem', () => {
    const result = build({
      files: [
        file('packages/app/package.json', 'config'),
        file('packages/app/src/index.ts'),
        file('crates/core/Cargo.toml', 'config'),
        file('crates/core/src/lib.rs'),
      ],
      parsed: parsedSnapshot({
        packages: [
          pkg('packages/app', 'packages/app/package.json', '@acme/app'),
          pkg('crates/core', 'crates/core/Cargo.toml', '@acme/app', 'cargo'),
        ],
        dependencies: [dependency('packages/app', '@acme/app', 'prod')],
      }),
    });

    let dependsOn = 0;
    result.graph.forEachEdge((_edge, attributes) => {
      if (attributes.type === 'depends_on') dependsOn += 1;
    });
    expect(dependsOn).toBe(0);
  });
});

describe('node metrics', () => {
  it('counts import degrees on every node and dependency counts on packages and the repo', () => {
    const files = [
      file('package.json', 'config'),
      file('src/a.ts'),
      file('src/b.ts'),
      file('packages/lib/package.json', 'config'),
      file('packages/lib/src/index.ts'),
    ];
    const packages = [
      pkg('', 'package.json', 'root'),
      pkg('packages/lib', 'packages/lib/package.json', '@acme/lib'),
    ];
    const dependencies = [
      dependency('', 'react', 'prod'),
      dependency('', 'typescript', 'dev'),
      dependency('', '@acme/lib', 'prod'),
      dependency('packages/lib', 'lodash', 'prod'),
      dependency('packages/lib', 'left-pad', 'prod'),
      dependency('packages/lib', 'vitest', 'dev'),
    ];
    const importReferences = [
      ref('src/a.ts', { kind: 'file', targetPath: 'src/b.ts' }),
      ref('src/a.ts', {
        kind: 'workspace',
        packageRootPath: 'packages/lib',
        targetPath: 'packages/lib/src/index.ts',
      }),
      ref('src/b.ts', { kind: 'external', packageName: 'react' }),
      ref('src/b.ts', { kind: 'unresolved' }),
    ];

    const { graph } = build({
      files,
      parsed: parsedSnapshot({ packages, dependencies, importReferences }),
    });

    expect(graph.getNodeAttribute('file:src/a.ts', 'importsOut')).toBe(2);
    expect(graph.getNodeAttribute('file:src/a.ts', 'importsIn')).toBe(0);
    expect(graph.getNodeAttribute('file:src/b.ts', 'importsIn')).toBe(1);
    expect(graph.getNodeAttribute('file:src/b.ts', 'importsOut')).toBe(0);
    expect(graph.getNodeAttribute('file:packages/lib/src/index.ts', 'importsIn')).toBe(1);
    expect(graph.getNodeAttribute('folder:src', 'importsIn')).toBe(0);
    expect(graph.getNodeAttribute('folder:src', 'importsOut')).toBe(0);
    expect(graph.getNodeAttribute('package:packages/lib', 'importsIn')).toBe(0);
    expect(graph.getNodeAttribute('repo:octo/hello', 'importsIn')).toBe(0);

    expect(graph.getNodeAttribute('file:src/b.ts', 'externalImports')).toBe(1);
    expect(graph.getNodeAttribute('file:src/b.ts', 'unresolvedImports')).toBe(1);
    expect(graph.getNodeAttribute('file:src/a.ts', 'externalImports')).toBe(0);

    expect(graph.getNodeAttributes('repo:octo/hello')).toMatchObject({
      prodDependencyCount: 1,
      devDependencyCount: 1,
      dependencyCount: 2,
    });
    expect(graph.getNodeAttributes('package:packages/lib')).toMatchObject({
      prodDependencyCount: 2,
      devDependencyCount: 1,
      dependencyCount: 3,
    });
  });
});

describe('determinism', () => {
  it('serializes imports and depends_on byte-identically across runs', () => {
    const files = [
      file('package.json', 'config'),
      file('packages/app/package.json', 'config'),
      file('packages/app/src/index.ts'),
      file('packages/core/package.json', 'config'),
      file('packages/core/src/index.ts'),
    ];
    const packages = [
      pkg('', 'package.json', 'root'),
      pkg('packages/app', 'packages/app/package.json', '@acme/app'),
      pkg('packages/core', 'packages/core/package.json', '@acme/core'),
    ];
    const dependencies = [dependency('packages/app', '@acme/core', 'prod')];
    const importReferences = [
      ref('packages/app/src/index.ts', {
        kind: 'workspace',
        packageRootPath: 'packages/core',
        targetPath: 'packages/core/src/index.ts',
      }),
    ];

    const input: GraphBuildInput = {
      repository: { owner: 'octo', name: 'hello' },
      files,
      parsed: parsedSnapshot({ packages, dependencies, importReferences }),
    };

    const first = serializeGraph(buildGraph(input));
    const second = serializeGraph(buildGraph(input));
    expect(first).toBe(second);

    const restored = MultiDirectedGraph.from(JSON.parse(first));
    expect(restored.hasEdge('depends_on:package:packages/app\u0000package:packages/core')).toBe(
      true,
    );
    expect(
      restored.hasEdge(
        'imports:file:packages/app/src/index.ts\u0000file:packages/core/src/index.ts',
      ),
    ).toBe(true);
  });
});
