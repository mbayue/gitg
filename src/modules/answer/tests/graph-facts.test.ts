import { describe, expect, it } from 'bun:test';
import {
  findGraphNode,
  selectBlastRadiusRows,
  selectCommunityRows,
  selectFileKindBreakdown,
  selectHubFiles,
  selectImporterRows,
} from '@/modules/answer';
import { type ParsedGraph, resolveFocusGraph } from '@/modules/graph';
import { GRAPH_FIXTURE } from './fixtures';

describe('selectHubFiles', () => {
  it('ranks file nodes by import degree with their stored facts', () => {
    const rows = selectHubFiles(GRAPH_FIXTURE);

    expect(rows.map((row) => row.nodeId)).toEqual([
      'file-a',
      'file-b',
      'file-c',
      'file-test',
      'file-doc',
      'file-lonely',
    ]);
    expect(rows[0]).toEqual({
      nodeId: 'file-a',
      label: 'a.ts',
      path: 'src/a.ts',
      fileClass: 'source',
      importsIn: 2,
      importsOut: 0,
      community: 0,
      complexityScore: 0.5,
    });
  });

  it('honours the limit and reads nothing from a missing graph', () => {
    expect(selectHubFiles(GRAPH_FIXTURE, 2).map((row) => row.nodeId)).toEqual(['file-a', 'file-b']);
    expect(selectHubFiles(null)).toEqual([]);
  });

  it('ranks files exactly as FocusGraph("hubs") does', () => {
    const tied: ParsedGraph = {
      ...GRAPH_FIXTURE,
      nodes: [
        ...GRAPH_FIXTURE.nodes,
        {
          key: 'file-0',
          attributes: { kind: 'file', path: 'src/0.ts', label: '0.ts', importsOut: 1 },
        },
      ],
    };
    const table = selectHubFiles(tied).map((row) => row.nodeId);

    expect(table).toEqual([...resolveFocusGraph(tied, { kind: 'hubs', limit: table.length }).ids]);
    expect(table.slice(0, 4)).toEqual(['file-a', 'file-b', 'file-0', 'file-c']);
  });
});

describe('selectBlastRadiusRows', () => {
  it('groups impacted files by hop depth, seed excluded', () => {
    const result = selectBlastRadiusRows(GRAPH_FIXTURE, 'src/a.ts');

    expect(result.missingTarget).toBe(false);
    expect(result.seed).toEqual({
      nodeId: 'file-a',
      label: 'a.ts',
      path: 'src/a.ts',
      fileClass: 'source',
    });
    expect(result.rows.map((row) => [row.nodeId, row.hop])).toEqual([
      ['file-b', 1],
      ['file-test', 1],
      ['file-c', 2],
    ]);
    expect(result.total).toBe(3);
  });

  it('finds the target loosely by label and by key', () => {
    expect(selectBlastRadiusRows(GRAPH_FIXTURE, 'a.ts').seed?.nodeId).toBe('file-a');
    expect(selectBlastRadiusRows(GRAPH_FIXTURE, 'file-a').seed?.nodeId).toBe('file-a');
    expect(findGraphNode(GRAPH_FIXTURE, 'SRC/A.TS')?.key).toBe('file-a');
  });

  it('seeds from the top hub when no target is named', () => {
    const result = selectBlastRadiusRows(GRAPH_FIXTURE);

    expect(result.seed?.nodeId).toBe('file-a');
    expect(result.rows.map((row) => row.nodeId)).toContain('file-b');
  });

  it('reports a named target nothing matches as missing', () => {
    const result = selectBlastRadiusRows(GRAPH_FIXTURE, 'nope.ts');

    expect(result).toEqual({ seed: null, rows: [], total: 0, missingTarget: true });
  });

  it('caps the walk at maxDepth', () => {
    const result = selectBlastRadiusRows(GRAPH_FIXTURE, 'src/a.ts', 1);

    expect(result.rows.map((row) => row.nodeId)).toEqual(['file-b', 'file-test']);
    expect(result.total).toBe(2);
  });

  it('reads nothing from a missing graph', () => {
    expect(selectBlastRadiusRows(null, 'src/a.ts')).toEqual({
      seed: null,
      rows: [],
      total: 0,
      missingTarget: true,
    });
    expect(selectBlastRadiusRows(null).missingTarget).toBe(false);
  });

  it('credits a workspace import of a package to its index file, like the server', () => {
    // `a.ts` imports the `packages/ui` package node, not `index.ts` itself
    // (server/engines/graph/tests/graph-blast-radius.test.ts).
    const workspace: ParsedGraph = {
      analysisId: GRAPH_FIXTURE.analysisId,
      sha: GRAPH_FIXTURE.sha,
      truncated: false,
      nodes: [
        {
          key: 'package:packages/ui',
          attributes: { kind: 'package', path: 'packages/ui', label: 'ui' },
        },
        {
          key: 'file:packages/ui/index.ts',
          attributes: { kind: 'file', path: 'packages/ui/index.ts', label: 'index.ts' },
        },
        {
          key: 'file:packages/app/a.ts',
          attributes: { kind: 'file', path: 'packages/app/a.ts', label: 'a.ts' },
        },
      ],
      edges: [
        {
          key: 'c1',
          source: 'package:packages/ui',
          target: 'file:packages/ui/index.ts',
          attributes: { type: 'contains' },
        },
        {
          key: 'i1',
          source: 'file:packages/app/a.ts',
          target: 'package:packages/ui',
          attributes: { type: 'imports' },
        },
      ],
    };

    const result = selectBlastRadiusRows(workspace, 'packages/ui/index.ts');

    expect(result.seed?.nodeId).toBe('file:packages/ui/index.ts');
    expect(result.rows.map((row) => [row.nodeId, row.hop])).toEqual([
      ['file:packages/app/a.ts', 1],
    ]);
  });
});

describe('selectImporterRows', () => {
  it('lists the direct importers of the named file, sorted by path', () => {
    const result = selectImporterRows(GRAPH_FIXTURE, 'src/a.ts');

    expect(result.missingTarget).toBe(false);
    expect(result.seed?.nodeId).toBe('file-a');
    expect(result.rows.map((row) => [row.nodeId, row.path])).toEqual([
      ['file-test', 'src/a.test.ts'],
      ['file-b', 'src/b.ts'],
    ]);
    expect(result.total).toBe(2);
  });

  it('lists nothing when no file imports it', () => {
    const result = selectImporterRows(GRAPH_FIXTURE, 'docs/guide.md');

    expect(result.missingTarget).toBe(false);
    expect(result.seed?.nodeId).toBe('file-doc');
    expect(result.rows).toEqual([]);
    expect(result.total).toBe(0);
  });

  it('finds the target loosely by label and by key', () => {
    expect(selectImporterRows(GRAPH_FIXTURE, 'a.ts').seed?.nodeId).toBe('file-a');
    expect(selectImporterRows(GRAPH_FIXTURE, 'file-a').seed?.nodeId).toBe('file-a');
  });

  it('reports a named target nothing matches as missing', () => {
    expect(selectImporterRows(GRAPH_FIXTURE, 'nope.ts')).toEqual({
      seed: null,
      rows: [],
      total: 0,
      missingTarget: true,
    });
  });

  it('reads nothing from a missing graph', () => {
    expect(selectImporterRows(null, 'src/a.ts')).toEqual({
      seed: null,
      rows: [],
      total: 0,
      missingTarget: true,
    });
  });

  it('credits a package import to the contained file, matching hop one of the blast radius', () => {
    // The workspace fixture from the blast-radius tests: importing the
    // `packages/ui` package credits `index.ts` as the importer target, so
    // the file's direct importers include `a.ts` even though the `imports`
    // edge targets the package node.
    const workspace: ParsedGraph = {
      analysisId: GRAPH_FIXTURE.analysisId,
      sha: GRAPH_FIXTURE.sha,
      truncated: false,
      nodes: [
        {
          key: 'package:packages/ui',
          attributes: { kind: 'package', path: 'packages/ui', label: 'ui' },
        },
        {
          key: 'file:packages/ui/index.ts',
          attributes: { kind: 'file', path: 'packages/ui/index.ts', label: 'index.ts' },
        },
        {
          key: 'file:packages/app/a.ts',
          attributes: { kind: 'file', path: 'packages/app/a.ts', label: 'a.ts' },
        },
      ],
      edges: [
        {
          key: 'c1',
          source: 'package:packages/ui',
          target: 'file:packages/ui/index.ts',
          attributes: { type: 'contains' },
        },
        {
          key: 'i1',
          source: 'file:packages/app/a.ts',
          target: 'package:packages/ui',
          attributes: { type: 'imports' },
        },
      ],
    };

    const result = selectImporterRows(workspace, 'packages/ui/index.ts');

    expect(result.rows.map((row) => row.nodeId)).toEqual(['file:packages/app/a.ts']);
  });

  it('lists the importers of the files a named package contains, like hop one of the blast radius', () => {
    // `a.ts` imports `packages/ui/index.ts` directly, never the package node.
    const workspace: ParsedGraph = {
      analysisId: GRAPH_FIXTURE.analysisId,
      sha: GRAPH_FIXTURE.sha,
      truncated: false,
      nodes: [
        {
          key: 'package:packages/ui',
          attributes: { kind: 'package', path: 'packages/ui', label: 'ui' },
        },
        {
          key: 'file:packages/ui/index.ts',
          attributes: { kind: 'file', path: 'packages/ui/index.ts', label: 'index.ts' },
        },
        {
          key: 'file:packages/app/a.ts',
          attributes: { kind: 'file', path: 'packages/app/a.ts', label: 'a.ts' },
        },
      ],
      edges: [
        {
          key: 'c1',
          source: 'package:packages/ui',
          target: 'file:packages/ui/index.ts',
          attributes: { type: 'contains' },
        },
        {
          key: 'i1',
          source: 'file:packages/app/a.ts',
          target: 'file:packages/ui/index.ts',
          attributes: { type: 'imports' },
        },
      ],
    };

    const importers = selectImporterRows(workspace, 'packages/ui');
    const hopOne = selectBlastRadiusRows(workspace, 'packages/ui', 1);

    expect(importers.seed?.nodeId).toBe('package:packages/ui');
    expect(importers.rows.map((row) => row.nodeId)).toEqual(['file:packages/app/a.ts']);
    expect(importers.rows.map((row) => row.nodeId)).toEqual(hopOne.rows.map((row) => row.nodeId));
  });
});

describe('findGraphNode', () => {
  it('prefers the exact-case path over a case twin listed first', () => {
    const twins: ParsedGraph = {
      ...GRAPH_FIXTURE,
      nodes: [
        {
          key: 'file:docs/README.md',
          attributes: { kind: 'file', path: 'docs/README.md', label: 'README.md' },
        },
        {
          key: 'file:docs/readme.md',
          attributes: { kind: 'file', path: 'docs/readme.md', label: 'readme.md' },
        },
      ],
      edges: [],
    };

    expect(findGraphNode(twins, 'docs/readme.md')?.key).toBe('file:docs/readme.md');
    expect(findGraphNode(twins, 'docs/README.md')?.key).toBe('file:docs/README.md');
    // A loosely typed path still folds case when no exact match exists.
    expect(findGraphNode(twins, 'DOCS/Readme.MD')?.key).toBe('file:docs/README.md');
  });
});

describe('selectCommunityRows', () => {
  it('groups files by community with counts, hubs and top kinds', () => {
    const rows = selectCommunityRows(GRAPH_FIXTURE);

    expect(rows).toEqual([
      {
        community: 0,
        fileCount: 3,
        hubLabel: 'a.ts',
        hubNodeId: 'file-a',
        topFileClasses: ['source', 'test'],
      },
      {
        community: 1,
        fileCount: 3,
        hubLabel: 'c.ts',
        hubNodeId: 'file-c',
        topFileClasses: ['source', 'doc'],
      },
    ]);
  });

  it('reads nothing from a missing graph', () => {
    expect(selectCommunityRows(null)).toEqual([]);
  });
});

describe('selectFileKindBreakdown', () => {
  it('counts files by class, largest first, with shares', () => {
    // 6 files: 4 source, 1 test, 1 doc.
    expect(selectFileKindBreakdown(GRAPH_FIXTURE)).toEqual([
      { fileClass: 'source', count: 4, share: 67 },
      { fileClass: 'test', count: 1, share: 17 },
      { fileClass: 'doc', count: 1, share: 17 },
    ]);
  });

  it('reads nothing from a missing graph', () => {
    expect(selectFileKindBreakdown(null)).toEqual([]);
  });
});
