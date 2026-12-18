import { describe, expect, it } from 'bun:test';
import {
  ancestorFolderPaths,
  buildFileTree,
  computeBlastRadius,
  countAffectedByFolder,
  filterFileTree,
  flattenFileTree,
  parseGraphBody,
} from '@/modules/graph';
import { FIXTURE } from './graph-fixture';

const graph = parseGraphBody(FIXTURE);

describe('buildFileTree and ancestorFolderPaths', () => {
  it('builds a sorted directory hierarchy from file nodes only', () => {
    const model = buildFileTree(graph, 'gitg');
    expect(model.totalFiles).toBe(5);
    expect(model.allFolderPaths).toEqual(['src']);
    expect(model.root.folders.map((folder) => folder.path)).toEqual(['src']);
    expect(model.root.files.map((file) => file.name)).toEqual(['lonely.ts']);
    expect(model.root.folders[0]?.files.map((file) => file.name)).toEqual([
      'a.test.ts',
      'a.ts',
      'b.ts',
      'c.ts',
    ]);
  });

  it('computes ancestor folders from shallowest to deepest', () => {
    expect(ancestorFolderPaths('src/app/routes/analysis/graph-workspace.tsx')).toEqual([
      'src',
      'src/app',
      'src/app/routes',
      'src/app/routes/analysis',
    ]);
    expect(ancestorFolderPaths('lonely.ts')).toEqual([]);
    expect(ancestorFolderPaths('')).toEqual([]);
  });
});

describe('filterFileTree and flattenFileTree', () => {
  it('filters by query text and blast radius membership', () => {
    const model = buildFileTree(graph, 'gitg');
    const queryFiltered = filterFileTree(model.root, { query: 'test' });
    expect(queryFiltered?.visibleCount).toBe(1);
    const flatQuery = flattenFileTree(queryFiltered, new Set(), true);
    expect(flatQuery.map((row) => row.key)).toEqual(['dir:src', 'file-test']);

    const blast = computeBlastRadius(graph, 'file-a');
    const blastFiltered = filterFileTree(model.root, {
      query: '',
      blastRadiusOnly: true,
      depths: blast.depths,
    });
    expect(blastFiltered?.visibleCount).toBe(4);
    const counts = countAffectedByFolder(model.root, blast.depths);
    expect(counts.get('src')).toBe(3);

    const folderBlast = computeBlastRadius(graph, 'folder-src');
    const folderCounts = countAffectedByFolder(model.root, folderBlast.depths);
    // folder-src contains file-a/b/c (depth 0 seeds) while src/a.test.ts imports file-a (depth 1).
    expect(folderCounts.get('src')).toBe(1);
  });

  it('handles 2,040-deep directory trees iteratively without stack overflow or descendant Set bloat', () => {
    const deepPath = `${Array.from({ length: 2040 }, (_, i) => `d${i % 10}`).join('/')}/leaf.ts`;
    const deepGraph = parseGraphBody({
      analysisId: '11111111-2222-4333-8444-555555555555',
      sha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
      truncated: false,
      graph: {
        options: {},
        attributes: {},
        nodes: [
          {
            key: 'file:origin',
            attributes: { kind: 'file', label: 'origin.ts', path: 'origin.ts' },
          },
          {
            key: 'file:deep',
            attributes: { kind: 'file', label: 'leaf.ts', path: deepPath },
          },
        ],
        edges: [
          {
            key: 'imp:deep>origin',
            source: 'file:deep',
            target: 'file:origin',
            attributes: { type: 'imports' },
          },
        ],
      },
    });

    const model = buildFileTree(deepGraph, 'deep');
    expect(model.totalFiles).toBe(2);
    expect(model.allFolderPaths).toHaveLength(2040);

    const filtered = filterFileTree(model.root, { query: 'leaf' });
    expect(filtered?.visibleCount).toBe(1);
    const flat = flattenFileTree(filtered, new Set(), true);
    expect(flat).toHaveLength(2041);

    const blast = computeBlastRadius(deepGraph, 'file:origin');
    const counts = countAffectedByFolder(model.root, blast.depths);
    expect(counts.get('d0')).toBe(1);
  });

  it('respects collapsed vs expanded folders when flattening', () => {
    const model = buildFileTree(graph, 'gitg');
    const unfiltered = filterFileTree(model.root, { query: '' });

    const collapsed = flattenFileTree(unfiltered, new Set());
    expect(collapsed.map((row) => row.key)).toEqual(['dir:src', 'file-lonely']);

    const expanded = flattenFileTree(unfiltered, new Set(['src']));
    expect(expanded.map((row) => row.key)).toEqual([
      'dir:src',
      'file-test',
      'file-a',
      'file-b',
      'file-c',
      'file-lonely',
    ]);
  });
});
