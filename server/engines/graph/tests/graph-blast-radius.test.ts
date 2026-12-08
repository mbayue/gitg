import { describe, expect, it } from 'bun:test';
import { MultiDirectedGraph } from 'graphology';
import type { Dependency, ImportReference, Package, ParsedSnapshot } from '../../parser/index';
import {
  blastRadius,
  buildGraph,
  type Graph,
  type GraphBuildInput,
  type GraphEdgeAttributes,
  type GraphEngineInputFile,
  type GraphNodeAttributes,
  serializeGraph,
} from '../index';

function file(path: string, fileClass: GraphEngineInputFile['fileClass'] = 'source') {
  return { path, size: 10, fileClass };
}

function pkg(rootPath: string, manifestPath: string, name: string): Package {
  return { ecosystem: 'npm', manager: 'npm', name, rootPath, manifestPath };
}

function dependency(packageRootPath: string, name: string): Dependency {
  return {
    ecosystem: 'npm',
    name,
    kind: 'prod',
    manifestPath: `${packageRootPath === '' ? '' : `${packageRootPath}/`}package.json`,
    packageRootPath,
  };
}

function ref(fromPath: string, targetPath: string): ImportReference {
  return {
    fromPath,
    specifier: targetPath,
    line: 1,
    typeOnly: false,
    resolution: { kind: 'file', targetPath },
  };
}

function directoryRef(fromPath: string, targetPath: string): ImportReference {
  return {
    fromPath,
    specifier: targetPath,
    line: 1,
    typeOnly: false,
    resolution: { kind: 'directory', targetPath },
  };
}

function workspaceRef(fromPath: string, packageRootPath: string): ImportReference {
  return {
    fromPath,
    specifier: packageRootPath,
    line: 1,
    typeOnly: false,
    resolution: { kind: 'workspace', packageRootPath },
  };
}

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

const APP_A = 'file:packages/app/src/a.ts';
const APP_B = 'file:packages/app/src/b.ts';
const LIB_C = 'file:packages/lib/src/c.ts';
const LIB_MANIFEST = 'file:packages/lib/package.json';
const TOOL_T = 'file:packages/tool/src/t.ts';

function workspaceInput(): GraphBuildInput {
  return {
    repository: { owner: 'octo', name: 'hello' },
    files: [
      file('packages/app/package.json', 'config'),
      file('packages/app/src/a.ts'),
      file('packages/app/src/b.ts'),
      file('packages/lib/package.json', 'config'),
      file('packages/lib/src/c.ts'),
      file('packages/tool/package.json', 'config'),
      file('packages/tool/src/t.ts'),
    ],
    parsed: parsedSnapshot({
      packages: [
        pkg('packages/app', 'packages/app/package.json', '@acme/app'),
        pkg('packages/lib', 'packages/lib/package.json', '@acme/lib'),
        pkg('packages/tool', 'packages/tool/package.json', '@acme/tool'),
      ],
      dependencies: [
        dependency('packages/app', '@acme/lib'),
        dependency('packages/tool', '@acme/lib'),
      ],
      importReferences: [
        ref('packages/app/src/a.ts', 'packages/app/src/b.ts'),
        ref('packages/app/src/b.ts', 'packages/lib/src/c.ts'),
      ],
    }),
  };
}

function workspaceGraph(): Graph {
  return buildGraph(workspaceInput()).graph;
}

/** Go-style fixture: `svc/api/h.go` imports the `svc/db` directory. */
function goInput(): GraphBuildInput {
  return {
    repository: { owner: 'octo', name: 'goapp' },
    files: [
      file('go.mod', 'config'),
      file('svc/api/h.go'),
      file('svc/api/x.go'),
      file('svc/db/d.go'),
    ],
    parsed: parsedSnapshot({
      importReferences: [
        directoryRef('svc/api/h.go', 'svc/db'),
        ref('svc/api/x.go', 'svc/api/h.go'),
      ],
    }),
  };
}

const GO_H = 'file:svc/api/h.go';
const GO_X = 'file:svc/api/x.go';
const GO_D = 'file:svc/db/d.go';
const GO_DB_DIR = 'folder:svc/db';

/** Workspace fixture: `packages/app/src/a.ts` imports `packages/ui` with no entry file. */
function workspacePackageInput(): GraphBuildInput {
  return {
    repository: { owner: 'octo', name: 'monorepo' },
    files: [
      file('packages/app/package.json', 'config'),
      file('packages/app/src/a.ts'),
      file('packages/ui/package.json', 'config'),
      file('packages/ui/index.ts'),
    ],
    parsed: parsedSnapshot({
      packages: [
        pkg('packages/app', 'packages/app/package.json', '@acme/app'),
        pkg('packages/ui', 'packages/ui/package.json', '@acme/ui'),
      ],
      importReferences: [workspaceRef('packages/app/src/a.ts', 'packages/ui')],
    }),
  };
}

const UI_INDEX = 'file:packages/ui/index.ts';

describe('blast radius', () => {
  it('returns the transitive dependents of a file including the seed', () => {
    const graph = workspaceGraph();

    expect(blastRadius(graph, LIB_C)).toEqual([APP_A, APP_B, LIB_C]);
  });

  it('limits the walk to direct importers at depth 1 and to the seed at depth 0', () => {
    const graph = workspaceGraph();

    expect(blastRadius(graph, LIB_C, { maxDepth: 1 })).toEqual([APP_B, LIB_C]);
    expect(blastRadius(graph, LIB_C, { maxDepth: 0 })).toEqual([LIB_C]);
  });

  it('seeds every file under a folder node', () => {
    const graph = workspaceGraph();

    expect(blastRadius(graph, 'folder:packages/lib/src', { maxDepth: 0 })).toEqual([LIB_C]);
    expect(blastRadius(graph, 'folder:packages/lib/src')).toEqual([APP_A, APP_B, LIB_C]);
  });

  it('seeds every file under a package node and follows imports only', () => {
    const graph = workspaceGraph();

    const radius = blastRadius(graph, 'package:packages/lib');
    expect(radius).toEqual([APP_A, APP_B, LIB_MANIFEST, LIB_C]);
    expect(radius).not.toContain(TOOL_T);
  });

  it('follows directory imports through the file’s containment ancestors', () => {
    const graph = buildGraph(goInput()).graph;

    expect(blastRadius(graph, GO_D)).toEqual([GO_H, GO_X, GO_D]);
    expect(blastRadius(graph, GO_DB_DIR)).toEqual([GO_H, GO_X, GO_D]);
  });

  it('counts ancestor importers as one hop for maxDepth', () => {
    const graph = buildGraph(goInput()).graph;

    expect(blastRadius(graph, GO_D, { maxDepth: 0 })).toEqual([GO_D]);
    expect(blastRadius(graph, GO_D, { maxDepth: 1 })).toEqual([GO_H, GO_D]);
    expect(blastRadius(graph, GO_D, { maxDepth: 2 })).toEqual([GO_H, GO_X, GO_D]);
    expect(blastRadius(graph, GO_DB_DIR, { maxDepth: 0 })).toEqual([GO_D]);
  });

  it('reaches the importer of a package target from a file inside it', () => {
    const graph = buildGraph(workspacePackageInput()).graph;

    expect(blastRadius(graph, UI_INDEX)).toEqual([APP_A, UI_INDEX]);
    expect(blastRadius(graph, UI_INDEX, { maxDepth: 0 })).toEqual([UI_INDEX]);
  });

  it('seeds a package target with its direct importers', () => {
    const graph = buildGraph(workspacePackageInput()).graph;

    expect(blastRadius(graph, 'package:packages/ui')).toEqual([
      APP_A,
      UI_INDEX,
      'file:packages/ui/package.json',
    ]);
    expect(blastRadius(graph, 'package:packages/ui', { maxDepth: 0 })).toEqual([
      UI_INDEX,
      'file:packages/ui/package.json',
    ]);
  });

  it('ignores contains and depends_on edges', () => {
    const graph = workspaceGraph();

    expect(blastRadius(graph, APP_B)).toEqual([APP_A, APP_B]);
    expect(graph.hasEdge('depends_on:package:packages/tool\u0000package:packages/lib')).toBe(true);
    expect(blastRadius(graph, 'package:packages/lib')).not.toContain(TOOL_T);
  });

  it('returns an empty list for an unknown node and the seed for a file with no importers', () => {
    const graph = workspaceGraph();

    expect(blastRadius(graph, 'file:does/not/exist.ts')).toEqual([]);
    expect(blastRadius(graph, APP_A)).toEqual([APP_A]);
  });

  it('gives the same answer on a graph rebuilt from serialized JSON', () => {
    const graph = workspaceGraph();
    const rebuilt = MultiDirectedGraph.from<GraphNodeAttributes, GraphEdgeAttributes>(
      JSON.parse(serializeGraph(buildGraph(workspaceInput()))),
    ) as unknown as Graph;

    expect(blastRadius(rebuilt, LIB_C)).toEqual(blastRadius(graph, LIB_C));
    expect(blastRadius(rebuilt, 'package:packages/lib')).toEqual(
      blastRadius(graph, 'package:packages/lib'),
    );
  });
});
