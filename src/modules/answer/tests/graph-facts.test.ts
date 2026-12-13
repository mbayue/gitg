import { describe, expect, it } from 'bun:test';
import {
  findGraphNode,
  selectBlastRadiusRows,
  selectCommunityRows,
  selectFileKindBreakdown,
  selectHubFiles,
} from '@/modules/answer';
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
      importsOut: 1,
      community: 0,
      complexityScore: 0.5,
    });
  });

  it('honours the limit and reads nothing from a missing graph', () => {
    expect(selectHubFiles(GRAPH_FIXTURE, 2).map((row) => row.nodeId)).toEqual(['file-a', 'file-b']);
    expect(selectHubFiles(null)).toEqual([]);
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
