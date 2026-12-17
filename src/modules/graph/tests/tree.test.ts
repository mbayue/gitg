import { describe, expect, it } from 'bun:test';
import {
  ancestorFolderPaths,
  buildFileTree,
  computeBlastRadius,
  countAffectedInFolder,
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
    const srcFolder = model.root.folders[0];
    expect(srcFolder).toBeDefined();
    if (srcFolder !== undefined) {
      expect(countAffectedInFolder(srcFolder, blast.depths, 'file-a')).toBe(3);
    }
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
