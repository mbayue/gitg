import { describe, expect, it } from 'bun:test';
import { buildDisplayGraph, highlightSets, parseGraphBody } from '@/modules/graph';
import { FIXTURE } from './graph-data.test';

const graph = parseGraphBody(FIXTURE);

describe('buildDisplayGraph', () => {
  it('carries every node and edge with finite ring coordinates', () => {
    const display = buildDisplayGraph(graph);

    expect(display.order).toBe(graph.nodes.length);
    expect(display.size).toBe(graph.edges.length);
    for (const node of graph.nodes) {
      const attrs = display.getNodeAttributes(node.key);
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
      expect(attrs.size).toBeGreaterThan(0);
      expect(attrs.color.length).toBeGreaterThan(0);
    }
  });

  it('survives a Strict Mode remount: a fresh build after clearing the first mount still has every node', () => {
    // React 19 Strict Mode runs mount, cleanup, mount. The renderer builds
    // inside its effect now, so the second mount gets a fresh full instance
    // even when the first mount's instance was cleared during cleanup.
    const firstMount = buildDisplayGraph(graph);
    firstMount.clear();
    expect(firstMount.order).toBe(0);

    const secondMount = buildDisplayGraph(graph);
    expect(secondMount.order).toBe(graph.nodes.length);
    expect(secondMount.size).toBe(graph.edges.length);
    expect(secondMount.hasNode('file-a')).toBe(true);
  });
});

describe('highlightSets', () => {
  it('highlights a hovered node, its neighbours and their incident edges', () => {
    const result = highlightSets(graph, {
      hoveredNodeId: 'file-a',
      selectedNodeId: null,
      focusedIds: [],
    });
    expect([...result.nodes].sort()).toEqual(['file-a', 'file-b', 'file-test', 'folder-src']);
    // e2 contains edges are incident too; only edges touching the seed set count.
    expect(result.edges.has('e6')).toBe(true);
    expect(result.edges.has('e7')).toBe(true);
    expect(result.edges.has('e5')).toBe(true);
    expect(result.edges.has('e8')).toBe(false);
  });

  it('passes a focused slice through and highlights edges touching it', () => {
    const result = highlightSets(graph, {
      hoveredNodeId: null,
      selectedNodeId: null,
      focusedIds: ['file-c', 'file-lonely'],
    });

    expect(result.active).toBe(true);
    expect([...result.nodes].sort()).toEqual(['file-c', 'file-lonely']);
    expect(result.edges.has('e5')).toBe(true);
    expect(result.edges.has('e4')).toBe(true);
    expect(result.edges.has('e6')).toBe(false);
  });

  it('highlights only the selection when nothing is hovered or focused', () => {
    const result = highlightSets(graph, {
      hoveredNodeId: null,
      selectedNodeId: 'file-b',
      focusedIds: [],
    });

    expect(result.active).toBe(true);
    expect([...result.nodes]).toEqual(['file-b']);
    expect(result.edges.has('e5')).toBe(true);
    expect(result.edges.has('e6')).toBe(true);
    expect(result.edges.has('e7')).toBe(false);
  });

  it('is inactive with empty sets when nothing is selected, hovered or focused', () => {
    const result = highlightSets(graph, {
      hoveredNodeId: null,
      selectedNodeId: null,
      focusedIds: [],
    });

    expect(result.active).toBe(false);
    expect(result.nodes.size).toBe(0);
    expect(result.edges.size).toBe(0);
  });
});
