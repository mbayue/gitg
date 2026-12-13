import { describe, expect, it } from 'bun:test';
import type { AnalysisView, StoredGraphBody } from '@/api/contracts';
import {
  dependentsFocus,
  focusCommunityAction,
  inspectNode,
  parseGraphBody,
  traceBlastRadiusFocus,
} from '@/modules/graph';

/**
 * The Node Inspector model (Spec #67 slice #70): deterministic facts and
 * local focus slices read only from the stored `Graph` + `Analysis`. Absent
 * metrics must stay absent — the UI never invents a `0` for a number the
 * snapshot did not record.
 */

function node(
  key: string,
  kind: 'repo' | 'folder' | 'file' | 'package',
  path: string,
  extra: Partial<StoredGraphBody['graph']['nodes'][number]['attributes']> = {},
): StoredGraphBody['graph']['nodes'][number] {
  return { key, attributes: { kind, path, label: path.split('/').pop() ?? path, ...extra } };
}

const FIXTURE: StoredGraphBody = {
  analysisId: '11111111-2222-4333-8444-555555555555',
  sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  truncated: false,
  graph: {
    options: {},
    attributes: {},
    nodes: [
      node('repo', 'repo', '', {
        label: 'gitg',
        packages: [
          { ecosystem: 'npm', manager: 'npm', name: 'gitg-mock', manifestPath: 'package.json' },
        ],
        dependencyCount: 3,
        prodDependencyCount: 2,
        devDependencyCount: 1,
      }),
      node('pkg-app', 'package', 'apps/web', {
        packages: [
          { ecosystem: 'npm', manager: 'npm', name: 'web', manifestPath: 'apps/web/package.json' },
        ],
        dependencyCount: 3,
        prodDependencyCount: 2,
        devDependencyCount: 1,
      }),
      node('folder-src', 'folder', 'src'),
      node('file-a', 'file', 'src/a.ts', {
        fileClass: 'source',
        community: 0,
        importsIn: 2,
        importsOut: 1,
        externalImports: 1,
        unresolvedImports: 0,
        metrics: {
          path: 'src/a.ts',
          loc: 120,
          importCount: 3,
          exportCount: 2,
          complexityScore: 4.5,
        },
      }),
      node('file-b', 'file', 'src/b.ts', {
        fileClass: 'source',
        community: 0,
        importsIn: 1,
        importsOut: 1,
      }),
      node('file-c', 'file', 'src/c.ts', {
        fileClass: 'source',
        community: 1,
        importsIn: 0,
        importsOut: 2,
      }),
      node('file-test', 'file', 'src/a.test.ts', {
        fileClass: 'test',
        community: 0,
        importsIn: 0,
        importsOut: 1,
      }),
      node('file-lonely', 'file', 'lonely.ts', {
        fileClass: 'source',
        community: 1,
        importsIn: 0,
        importsOut: 0,
      }),
      node('file-orphan', 'file', 'orphan.ts', { fileClass: 'source' }),
    ],
    edges: [
      { key: 'e1', source: 'repo', target: 'folder-src', attributes: { type: 'contains' } },
      { key: 'e2', source: 'folder-src', target: 'file-a', attributes: { type: 'contains' } },
      { key: 'e3', source: 'folder-src', target: 'file-b', attributes: { type: 'contains' } },
      { key: 'e4', source: 'folder-src', target: 'file-c', attributes: { type: 'contains' } },
      { key: 'e5', source: 'file-c', target: 'file-b', attributes: { type: 'imports' } },
      { key: 'e6', source: 'file-b', target: 'file-a', attributes: { type: 'imports' } },
      { key: 'e6b', source: 'file-b', target: 'file-a', attributes: { type: 'imports' } },
      { key: 'e7', source: 'file-test', target: 'file-a', attributes: { type: 'imports' } },
      { key: 'e8', source: 'pkg-app', target: 'repo', attributes: { type: 'depends_on' } },
      {
        key: 'e9',
        source: 'file-a',
        target: 'file-lonely',
        attributes: { type: 'imports', typeOnly: true },
      },
    ],
  },
};

const graph = parseGraphBody(FIXTURE);

const view: Pick<AnalysisView, 'packages' | 'dependencies'> = {
  packages: [
    {
      ecosystem: 'npm',
      manager: 'npm',
      name: 'gitg-mock',
      rootPath: '',
      manifestPath: 'package.json',
    },
    {
      ecosystem: 'npm',
      manager: 'npm',
      name: 'web',
      rootPath: 'apps/web',
      manifestPath: 'apps/web/package.json',
    },
  ],
  dependencies: [
    {
      ecosystem: 'npm',
      name: 'react',
      kind: 'dependencies',
      manifestPath: 'package.json',
      packageRootPath: '',
    },
    {
      ecosystem: 'npm',
      name: 'typescript',
      kind: 'devDependencies',
      manifestPath: 'package.json',
      packageRootPath: '',
    },
    {
      ecosystem: 'npm',
      name: 'left-pad',
      kind: 'dependencies',
      manifestPath: 'apps/web/package.json',
      packageRootPath: 'apps/web',
    },
  ],
};

describe('inspectNode identity and metrics', () => {
  it('returns recorded file metrics, counts, package and community facts', () => {
    const inspection = inspectNode(graph, view, 'file-a');
    expect(inspection).not.toBeNull();
    expect(inspection?.label).toBe('a.ts');
    expect(inspection?.path).toBe('src/a.ts');
    expect(inspection?.kind).toBe('file');
    expect(inspection?.fileClass).toBe('source');
    expect(inspection?.community).toBe(0);
    expect(inspection?.communityFileCount).toBe(3);
    expect(inspection?.metrics).toEqual({
      loc: 120,
      importCount: 3,
      exportCount: 2,
      complexityScore: 4.5,
    });
    expect(inspection?.importsIn).toBe(2);
    expect(inspection?.importsOut).toBe(1);
    expect(inspection?.externalImports).toBe(1);
    // A recorded 0 stays 0; only absent numbers are undefined.
    expect(inspection?.unresolvedImports).toBe(0);
    expect(inspection?.packages).toEqual([
      expect.objectContaining({ name: 'gitg-mock', manifestPath: 'package.json' }),
    ]);
    expect(inspection?.declaredDependencies).toEqual([]);
  });

  it('never invents zeros for absent metrics or counts', () => {
    const inspection = inspectNode(graph, view, 'file-b');
    expect(inspection?.metrics).toBeUndefined();
    expect(inspection?.externalImports).toBeUndefined();
    expect(inspection?.unresolvedImports).toBeUndefined();
    expect(inspection?.dependencyCount).toBeUndefined();
  });

  it('returns null for an unknown node', () => {
    expect(inspectNode(graph, view, 'nope')).toBeNull();
  });

  it('tolerates a missing analysis view', () => {
    const inspection = inspectNode(graph, null, 'file-a');
    expect(inspection?.packages).toEqual([]);
    expect(inspection?.declaredDependencies).toEqual([]);
    expect(inspection?.metrics?.loc).toBe(120);
  });
});

describe('inspectNode connections', () => {
  it('splits incoming and outgoing connections sorted by path, deduplicated', () => {
    const inspection = inspectNode(graph, view, 'file-a');
    // folder-src (path "src") contains a; file-test and file-b import it.
    // The parallel b->a edge must not list file-b twice.
    expect(inspection?.incoming.map((item) => item.key)).toEqual([
      'folder-src',
      'file-test',
      'file-b',
    ]);
    expect(inspection?.incoming.map((item) => [item.edgeType, item.kind])).toEqual([
      ['contains', 'folder'],
      ['imports', 'file'],
      ['imports', 'file'],
    ]);
    expect(inspection?.outgoing).toEqual([
      expect.objectContaining({
        key: 'file-lonely',
        label: 'lonely.ts',
        path: 'lonely.ts',
        kind: 'file',
        edgeType: 'imports',
        typeOnly: true,
      }),
    ]);
  });

  it('shows no connections for an isolated node', () => {
    const inspection = inspectNode(graph, view, 'file-orphan');
    expect(inspection?.incoming).toEqual([]);
    expect(inspection?.outgoing).toEqual([]);
    expect(inspection?.community).toBeUndefined();
    expect(inspection?.communityFileCount).toBeUndefined();
  });
});

describe('inspectNode package facts', () => {
  it('resolves package membership and declared dependencies for a package node', () => {
    const inspection = inspectNode(graph, view, 'pkg-app');
    expect(inspection?.kind).toBe('package');
    expect(inspection?.packages).toEqual([
      expect.objectContaining({
        name: 'web',
        rootPath: 'apps/web',
        manifestPath: 'apps/web/package.json',
      }),
    ]);
    expect(inspection?.dependencyCount).toBe(3);
    expect(inspection?.prodDependencyCount).toBe(2);
    expect(inspection?.devDependencyCount).toBe(1);
    expect(inspection?.declaredDependencies.map((dependency) => dependency.name)).toEqual([
      'left-pad',
    ]);
    expect(inspection?.outgoing.map((item) => [item.key, item.edgeType])).toEqual([
      ['repo', 'depends_on'],
    ]);
    expect(inspection?.metrics).toBeUndefined();
  });

  it('resolves root declared dependencies for the repo node', () => {
    const inspection = inspectNode(graph, view, 'repo');
    expect(inspection?.dependencyCount).toBe(3);
    expect(inspection?.declaredDependencies.map((dependency) => dependency.name)).toEqual([
      'react',
      'typescript',
    ]);
    expect(inspection?.incoming.map((item) => item.key)).toEqual(['pkg-app']);
  });
});

describe('local zero-model-call action resolvers', () => {
  it('traces blast radius transitively through importers', () => {
    const focus = traceBlastRadiusFocus(graph, 'file-a');
    expect(focus?.ids).toEqual(['file-a', 'file-b', 'file-c', 'file-test']);
    expect(focus?.label).toBe('Blast radius of a.ts');
  });

  it('focuses the community slice when the node belongs to one', () => {
    const focus = focusCommunityAction(graph, 'file-a');
    expect(focus?.ids).toEqual(['file-a', 'file-b', 'file-test']);
    expect(focus?.label).toBe('Community 0');
  });

  it('focuses direct dependents only, excluding transitive importers', () => {
    const focus = dependentsFocus(graph, 'file-a');
    expect(focus?.ids).toEqual(['file-a', 'file-b', 'file-test']);
    expect(focus?.label).toBe('Dependents of a.ts');
  });

  it('includes depends_on dependents as well as importers', () => {
    const focus = dependentsFocus(graph, 'repo');
    expect(focus?.ids).toEqual(['pkg-app', 'repo']);
    expect(focus?.label).toBe('Dependents of gitg');
  });

  it('handles an isolated node: itself only, no community slice', () => {
    expect(traceBlastRadiusFocus(graph, 'file-orphan')?.ids).toEqual(['file-orphan']);
    expect(dependentsFocus(graph, 'file-orphan')?.ids).toEqual(['file-orphan']);
    expect(focusCommunityAction(graph, 'file-orphan')).toBeNull();
  });

  it('returns null for an unknown node from every resolver', () => {
    expect(traceBlastRadiusFocus(graph, 'nope')).toBeNull();
    expect(focusCommunityAction(graph, 'nope')).toBeNull();
    expect(dependentsFocus(graph, 'nope')).toBeNull();
  });
});
