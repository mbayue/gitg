import { describe, expect, it } from 'bun:test';
import type { StoredGraphBody } from '@/api/contracts';
import {
  assignCommunityRingCoordinates,
  communityColor,
  defaultGraphFilter,
  edgeBaseColor,
  edgeBaseSize,
  fadedColor,
  isEdgeVisible,
  isNodeVisible,
  nodeColor,
  nodeSize,
  nodesByKey,
  parseGraphBody,
  resolveFocusGraph,
  UNCLUSTERED_COLOR,
} from '@/modules/graph';
import { FIXTURE, node } from './graph-fixture';

const graph = parseGraphBody(FIXTURE);
const byKey = nodesByKey(graph.nodes);
const filter = defaultGraphFilter();

function mustNode(key: string): StoredGraphBody['graph']['nodes'][number] {
  const found = byKey.get(key);
  if (found === undefined) throw new Error(`missing node ${key}`);
  return found;
}

describe('the default graph filter', () => {
  it('shows entry and source file nodes and folder nodes, hides packages, repo, and other classes', () => {
    expect(isNodeVisible(mustNode('file-a'), filter)).toBe(true);
    expect(isNodeVisible(mustNode('folder-src'), filter)).toBe(true);
    expect(isNodeVisible(mustNode('pkg-app'), filter)).toBe(false);
    expect(isNodeVisible(mustNode('repo'), filter)).toBe(false);
    expect(isNodeVisible(mustNode('file-test'), filter)).toBe(false);
  });

  it('shows imports and contains edges between visible nodes, hides hidden endpoints', () => {
    const edge = (key: string) => {
      const found = graph.edges.find((candidate) => candidate.key === key);
      if (found === undefined) throw new Error(`missing edge ${key}`);
      return found;
    };
    expect(isEdgeVisible(edge('e5'), filter, byKey)).toBe(true);
    expect(isEdgeVisible(edge('e2'), filter, byKey)).toBe(true);
    // depends_on targets the hidden repo/package nodes, so it stays hidden by default.
    expect(isEdgeVisible(edge('e8'), filter, byKey)).toBe(false);
    expect(isEdgeVisible(edge('e7'), filter, byKey)).toBe(false);
  });
});

describe('community ring coordinates', () => {
  it('are deterministic, complete and finite', () => {
    const first = assignCommunityRingCoordinates(graph.nodes);
    const second = assignCommunityRingCoordinates(graph.nodes);

    expect(first.size).toBe(graph.nodes.length);
    expect([...first.entries()]).toEqual([...second.entries()]);
    for (const { x, y } of first.values()) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
    }
  });
});

describe('community colors', () => {
  it('are stable per community and wrap deterministically', () => {
    expect(communityColor(0)).toBe(communityColor(0));
    expect(communityColor(24)).toBe(communityColor(0));
    expect(communityColor(undefined)).toBe(UNCLUSTERED_COLOR);
  });
});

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

describe('node sizing', () => {
  it('fixes structure-node sizes and grows file nodes with capped coupling', () => {
    expect(nodeSize(mustNode('repo'))).toBe(9);
    expect(nodeSize(mustNode('pkg-app'))).toBe(7);
    expect(nodeSize(mustNode('folder-src'))).toBe(4.5);
    // file-a coupling 2 -> 3.2 + 2 * 0.35; file-lonely coupling 0 -> 3.2.
    expect(nodeSize(mustNode('file-a'))).toBeCloseTo(3.9);
    expect(nodeSize(mustNode('file-lonely'))).toBe(3.2);
    const hub = node('hub', 'file', 'src/hub.ts', { importsIn: 30, importsOut: 30 });
    expect(nodeSize(hub)).toBeCloseTo(9.5);
  });
});

describe('community ring spacing', () => {
  it('places two communities on the wide ring (centres 60 out)', () => {
    const coords = assignCommunityRingCoordinates(graph.nodes);
    // Community 0 centre (60, 0); file-a is first (angle 0) in its 3-file ring.
    const a = coords.get('file-a');
    expect(a?.x).toBeCloseTo(60 + (8 + Math.sqrt(3) * 4));
    expect(a?.y).toBeCloseTo(0);
    // Community 1 centre (-60, 0); file-c is first in its 2-file ring.
    const c = coords.get('file-c');
    expect(c?.x).toBeCloseTo(-60 + (8 + Math.sqrt(2) * 4));
    expect(c?.y).toBeCloseTo(0);
  });

  it('places centred structure nodes on radius 14', () => {
    const coords = assignCommunityRingCoordinates(graph.nodes);
    for (const key of ['repo', 'pkg-app', 'folder-src']) {
      const point = coords.get(key);
      expect(Math.hypot(point?.x ?? 0, point?.y ?? 0)).toBeCloseTo(14);
    }
  });

  it('centres a single community on the origin ring', () => {
    const coords = assignCommunityRingCoordinates([
      node('only', 'file', 'only.ts', { community: 0 }),
    ]);
    const point = coords.get('only');
    // Ring radius 8 + 1 * 4 = 12 at angle 0 around (0, 0).
    expect(point?.x).toBeCloseTo(12);
    expect(point?.y).toBeCloseTo(0);
  });
});

describe('theme-aware edge palette and fading', () => {
  it('returns legible per-theme edge colors and sizes', () => {
    expect(edgeBaseColor('imports', 'dark')).toBe('#7c93a8');
    expect(edgeBaseColor('depends_on', 'dark')).toBe('#2dd4bf');
    expect(edgeBaseColor('contains', 'dark')).toBe('#475569');
    expect(edgeBaseColor('imports', 'light')).toBe('#64748b');
    expect(edgeBaseColor('depends_on', 'light')).toBe('#0f766e');
    expect(edgeBaseColor('contains', 'light')).toBe('#94a3b8');
    expect(edgeBaseSize('contains')).toBe(0.7);
    expect(edgeBaseSize('imports')).toBe(1.2);
    expect(edgeBaseSize('depends_on')).toBe(1.2);
  });

  it('fades toward the theme backdrop instead of brightening dimmed fills', () => {
    expect(fadedColor('#ffffff', 'dark')).toBe('#525e66');
    expect(fadedColor('#ffffff', 'light')).toBe('#e5ecee');
    expect(fadedColor('#000000', 'dark')).toBe('#0b161e');
    expect(fadedColor('not-a-color', 'dark')).toBe('#0f1f2a');
    expect(fadedColor('not-a-color', 'light')).toBe('#dbe4e8');
  });

  it('uses luminous community and structure colors in dark theme while preserving light defaults', () => {
    expect(communityColor(0, 'light')).not.toBe(communityColor(0, 'dark'));
    expect(communityColor(12, 'dark')).toBe(communityColor(0, 'dark'));
    expect(nodeColor(node('pkg-app', 'package', 'pkg-app'), 'light')).toBe('#334155');
    expect(nodeColor(node('pkg-app', 'package', 'pkg-app'), 'dark')).toBe('#cbd5e1');
  });
});
