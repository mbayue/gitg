import { describe, expect, it } from 'bun:test';
import { parseGraphBody, resolveFocusGraph } from '@/modules/graph';
import { FIXTURE, node } from './graph-fixture';

const graph = parseGraphBody(FIXTURE);

describe('FocusGraph resolution', () => {
  it('resolves hubs by import degree', () => {
    const result = resolveFocusGraph(graph, { kind: 'hubs', limit: 1 });
    expect(result.ids).toEqual(['file-a']);
  });

  it('resolves blast radius transitively through reverse imports', () => {
    const result = resolveFocusGraph(graph, { kind: 'blastRadius', path: 'src/a.ts' });
    expect(result.ids).toEqual(['file-a', 'file-b', 'file-c', 'file-test']);
  });

  it('resolves a folder to the files it contains', () => {
    const result = resolveFocusGraph(graph, { kind: 'folder', path: 'src' });
    expect(result.ids).toContain('file-a');
    expect(result.ids).toContain('file-c');
    expect(result.ids).not.toContain('file-lonely');
  });

  it('resolves file class, community, diagnostics and isolated files', () => {
    expect(resolveFocusGraph(graph, { kind: 'fileClass', fileClass: 'test' }).ids).toEqual([
      'file-test',
    ]);
    expect(resolveFocusGraph(graph, { kind: 'community', community: 1 }).ids).toEqual([
      'file-c',
      'file-lonely',
    ]);
    expect(
      resolveFocusGraph(graph, { kind: 'diagnostics' }, { diagnosticPaths: new Set(['src/b.ts']) })
        .ids,
    ).toEqual(['file-b']);
    expect(resolveFocusGraph(graph, { kind: 'isolated' }).ids).toEqual(['file-lonely']);
  });

  it('resolves an unknown blast-radius seed to nothing', () => {
    expect(resolveFocusGraph(graph, { kind: 'blastRadius', path: 'nope.ts' }).ids).toEqual([]);
  });

  it('counts only imports edges for isolated files, so a contained file can be isolated', () => {
    const withParents = parseGraphBody({
      ...FIXTURE,
      graph: {
        ...FIXTURE.graph,
        nodes: [...FIXTURE.graph.nodes, node('file-readme', 'file', 'src/README.md')],
        edges: [
          ...FIXTURE.graph.edges,
          { key: 'e9', source: 'repo', target: 'file-lonely', attributes: { type: 'contains' } },
          {
            key: 'e10',
            source: 'folder-src',
            target: 'file-readme',
            attributes: { type: 'contains' },
          },
        ],
      },
    });

    expect(resolveFocusGraph(withParents, { kind: 'isolated' }).ids).toEqual([
      'file-lonely',
      'file-readme',
    ]);
  });

  it('resolves a folder name only against folder nodes', () => {
    // `lonely` is a substring of the file `lonely.ts`, but no folder matches it.
    expect(resolveFocusGraph(graph, { kind: 'folder', path: 'lonely' })).toEqual({
      kind: 'folder',
      ids: [],
      label: 'Folder',
    });
    expect(resolveFocusGraph(graph, { kind: 'folder', path: 'src/a.ts' }).ids).toEqual([]);
    expect(resolveFocusGraph(graph, { kind: 'folder', path: 'sr' }).label).toBe('src');
  });

  it('ranks hubs by degree, then imports in, then key', () => {
    // Every file below has degree 2; file-0 and file-c have no imports in, so
    // they rank after file-a and file-b even though file-0 sorts first by key.
    const tied = parseGraphBody({
      ...FIXTURE,
      graph: {
        ...FIXTURE.graph,
        nodes: [
          ...FIXTURE.graph.nodes,
          node('file-0', 'file', 'src/0.ts', { importsIn: 0, importsOut: 2 }),
        ],
      },
    });
    expect(resolveFocusGraph(tied, { kind: 'hubs', limit: 4 }).ids).toEqual([
      'file-a',
      'file-b',
      'file-0',
      'file-c',
    ]);
  });
});
