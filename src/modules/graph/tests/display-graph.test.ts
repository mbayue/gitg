import { describe, expect, it } from 'bun:test';
import {
  buildDisplayGraph,
  framedCameraTarget,
  highlightSets,
  isPristineCameraState,
  minNodeSizeForScale,
  parseGraphBody,
} from '@/modules/graph';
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

describe('framedCameraTarget and pristine camera check', () => {
  it('computes centered framed bounds with padded bounded ratio and ignores non-finite coords', () => {
    expect(framedCameraTarget([])).toBeNull();
    expect(framedCameraTarget([{ x: Number.NaN, y: 0.5 }])).toBeNull();

    expect(framedCameraTarget([{ x: 0.25, y: 0.75 }])).toEqual({
      x: 0.25,
      y: 0.75,
      ratio: 0.2,
    });

    expect(
      framedCameraTarget([
        { x: 0.2, y: 0.3 },
        { x: 0.6, y: 0.5 },
        { x: Number.POSITIVE_INFINITY, y: 0.9 },
      ]),
    ).toEqual({
      x: 0.4,
      y: 0.4,
      ratio: 0.4 * 1.35,
    });

    expect(
      framedCameraTarget([
        { x: 0, y: 0 },
        { x: 0.9, y: 0.9 },
      ])?.ratio,
    ).toBe(1);
  });

  it('fits a wide cluster inside a short landscape stage by its height', () => {
    // Mobile peek stage: 390x200 with 48px padding => usable 294x104.
    const usableAspect = 294 / 104;
    const cluster = [
      { x: 0.39, y: 0.42 },
      { x: 0.58, y: 0.64 },
    ];
    const target = framedCameraTarget(cluster, usableAspect);
    // Height 0.22 dominates: 0.22 * 1.35 = 0.297 (not the square-stage 0.257 nor clamped).
    expect(target?.ratio).toBeCloseTo(0.22 * 1.35);
    // Portrait stage transposes: width dominates.
    const portrait = framedCameraTarget(cluster, 1 / usableAspect);
    expect(portrait?.ratio).toBeCloseTo(0.19 * 1.35);
    // Omitting aspect keeps the square-stage rule.
    expect(framedCameraTarget(cluster)?.ratio).toBeCloseTo(0.22 * 1.35);
  });

  it('floors node size from the camera scale, and only when both are positive', () => {
    expect(minNodeSizeForScale(3, 0.75)).toBe(4);
    expect(minNodeSizeForScale(0, 0.75)).toBe(0);
    expect(minNodeSizeForScale(3, 0)).toBe(0);
    expect(minNodeSizeForScale(3, Number.NaN)).toBe(0);
  });

  it('recognizes Sigma default camera state within float epsilon', () => {
    expect(isPristineCameraState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 })).toBe(true);
    expect(isPristineCameraState({ x: 0.5000001, y: 0.5, ratio: 1, angle: 0 })).toBe(true);
    expect(isPristineCameraState({ x: 0, y: 0, ratio: 1, angle: 0 })).toBe(false);
    expect(isPristineCameraState({ x: 0.5, y: 0.5, ratio: 0.6, angle: 0 })).toBe(false);
    expect(isPristineCameraState({ x: 0.5, y: 0.5, ratio: 1, angle: 0.1 })).toBe(false);
  });
});
