import { MultiDirectedGraph } from 'graphology';
import FA2Layout from 'graphology-layout-forceatlas2';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import Sigma from 'sigma';
import type { StoredGraphEdge, StoredGraphNode } from '@/api/contracts';
import {
  assignCommunityRingCoordinates,
  defaultGraphFilter,
  type GraphFilter,
  isEdgeVisible,
  isNodeVisible,
  neighborsOf,
  nodeColor,
  nodeSize,
  nodesByKey,
  type ParsedGraph,
} from './data';
import { useGraphUiStore } from './store';

/**
 * The live Sigma.js WebGL renderer (sibling entrypoint: `sigma` crashes in
 * non-DOM runtimes, so this file stays out of the pure module entry).
 *
 * Lifecycle: ring coordinates paint frame 1, a bounded ForceAtlas2 pass
 * refines off the critical path (skipped under reduced motion), reducers do
 * hover/focus dimming on the CPU per frame, and unmount kills Sigma then
 * clears the graphology instance for React 19 Strict Mode safety.
 */

interface SigmaNodeAttrs extends Record<string, unknown> {
  x: number;
  y: number;
  size: number;
  color: string;
  label: string;
  kind: StoredGraphNode['attributes']['kind'];
  path: string;
  fileClass: string;
}

interface SigmaEdgeAttrs extends Record<string, unknown> {
  type: StoredGraphEdge['attributes']['type'];
  color: string;
  size: number;
}

const EDGE_COLORS: Record<string, string> = {
  imports: '#64748b',
  depends_on: '#334155',
  contains: '#94a3b8',
};

function faded(hex: string): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (match === null) return '#94a3b8';
  const value = Number.parseInt(match[1] ?? '94a3b8', 16);
  const target = 0x94a3b8;
  const mix = (from: number, to: number): number => Math.round(from + (to - from) * 0.72);
  const r = mix((value >> 16) & 255, (target >> 16) & 255);
  const g = mix((value >> 8) & 255, (target >> 8) & 255);
  const b = mix(value & 255, target & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function reducedMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

export function SigmaGraph({
  graph,
  filter = defaultGraphFilter(),
  onSelect,
}: {
  readonly graph: ParsedGraph;
  readonly filter?: GraphFilter;
  /** Fired on node click and empty-canvas click, beside the UI store. */
  readonly onSelect?: (nodeId: string | null) => void;
}): ReactNode {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sigmaRef = useRef<Sigma<SigmaNodeAttrs, SigmaEdgeAttrs> | null>(null);
  const selectedNodeId = useGraphUiStore((state) => state.selectedNodeId);
  const hoveredNodeId = useGraphUiStore((state) => state.hoveredNodeId);
  const focusedIds = useGraphUiStore((state) => state.focusedIds);
  const selectNode = useGraphUiStore((state) => state.selectNode);
  const setHovered = useGraphUiStore((state) => state.setHovered);

  const model = useMemo(() => {
    const coordinates = assignCommunityRingCoordinates(graph.nodes);
    const display = new MultiDirectedGraph<SigmaNodeAttrs, SigmaEdgeAttrs>();
    for (const node of graph.nodes) {
      const position = coordinates.get(node.key) ?? { x: 0, y: 0 };
      display.addNode(node.key, {
        x: position.x,
        y: position.y,
        size: nodeSize(node),
        color: nodeColor(node),
        label: node.attributes.label,
        kind: node.attributes.kind,
        path: node.attributes.path,
        fileClass: node.attributes.fileClass ?? '',
      });
    }
    for (const edge of graph.edges) {
      if (!display.hasNode(edge.source) || !display.hasNode(edge.target)) continue;
      display.addEdgeWithKey(edge.key, edge.source, edge.target, {
        type: edge.attributes.type,
        color: EDGE_COLORS[edge.attributes.type] ?? '#64748b',
        size: edge.attributes.type === 'contains' ? 0.4 : 0.7,
      });
    }
    return display;
  }, [graph]);

  const byKey = useMemo(() => nodesByKey(graph.nodes), [graph]);
  const visibleCount = useMemo(
    () => graph.nodes.filter((node) => isNodeVisible(node, filter)).length,
    [graph, filter],
  );

  // Reducer state lives in a ref so frame callbacks never stale-close.
  const visualRef = useRef({
    hovered: hoveredNodeId,
    selected: selectedNodeId,
    focused: new Set<string>(),
    filter,
  });
  visualRef.current = {
    hovered: hoveredNodeId,
    selected: selectedNodeId,
    focused: new Set(focusedIds),
    filter,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;

    const highlightFor = (nodeId: string): Set<string> => {
      const visual = visualRef.current;
      if (visual.hovered !== null && visual.hovered.length > 0) {
        const { incoming, outgoing } = neighborsOf(graph, visual.hovered);
        return new Set([visual.hovered, ...incoming, ...outgoing]);
      }
      if (visual.focused.size > 0) return visual.focused;
      if (visual.selected !== null && visual.selected.length > 0) return new Set([visual.selected]);
      return new Set([nodeId]);
    };

    const sigma = new Sigma<SigmaNodeAttrs, SigmaEdgeAttrs>(model, container, {
      settings: { allowInvalidContainer: true },
      nodeReducer: (key, data, _attrs) => {
        const visual = visualRef.current;
        const stored = byKey.get(key);
        if (stored === undefined || !isNodeVisible(stored, visual.filter)) {
          return { ...data, visibility: 'hidden' };
        }
        const active =
          visual.hovered !== null || visual.focused.size > 0 || visual.selected !== null;
        if (!active) return data;
        const highlight = highlightFor(key);
        if (!highlight.has(key)) return { ...data, color: faded(data.color), label: '' };
        return { ...data, size: data.size + 2 };
      },
      edgeReducer: (key, data, _attrs, _state, _graphState, edgeGraph) => {
        const visual = visualRef.current;
        const source = edgeGraph.source(key);
        const target = edgeGraph.target(key);
        const storedEdge = graph.edges.find((edge) => edge.key === key);
        if (storedEdge === undefined || !isEdgeVisible(storedEdge, visual.filter, byKey)) {
          return { ...data, visibility: 'hidden' };
        }
        const active =
          visual.hovered !== null || visual.focused.size > 0 || visual.selected !== null;
        if (!active) return data;
        const highlightSource = highlightFor(source);
        if (!highlightSource.has(source) && !highlightSource.has(target)) {
          return { ...data, color: faded(data.color) };
        }
        return data;
      },
    });
    sigmaRef.current = sigma;

    sigma.on('enterNode', ({ node }) => setHovered(node));
    sigma.on('leaveNode', () => setHovered(null));
    sigma.on('clickNode', ({ node }) => {
      selectNode(node);
      onSelect?.(node);
    });
    sigma.on('clickStage', () => {
      selectNode(null);
      onSelect?.(null);
    });

    // Bounded off-critical-path refinement; reduced motion keeps the rings.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!reducedMotion() && model.order > 1 && model.order <= 4000) {
      timer = setTimeout(() => {
        try {
          FA2Layout.assign(model, {
            iterations: 40,
            settings: { barnesHutOptimize: true },
          });
          sigma.refresh();
        } catch {
          // A failed refinement keeps the deterministic ring layout.
        }
      }, 0);
    }

    return () => {
      clearTimeout(timer);
      sigma.kill();
      sigmaRef.current = null;
      model.clear();
    };
  }, [model, graph, byKey, selectNode, setHovered, onSelect]);

  useEffect(() => {
    // Refresh is the point: selection, hover, focus and filter changes all
    // repaint through the reducers, which read the mirrored visual state.
    void hoveredNodeId;
    void selectedNodeId;
    void focusedIds;
    void filter;
    sigmaRef.current?.refresh();
  }, [hoveredNodeId, selectedNodeId, focusedIds, filter]);

  return (
    <div
      className="relative h-full w-full"
      data-graph-nodes={visibleCount}
      data-focused-nodes={focusedIds.join(',')}
      data-selected-node={selectedNodeId ?? ''}
      role="img"
      aria-label={`Repository graph showing ${visibleCount} nodes`}
    >
      <div ref={containerRef} className="absolute inset-0" />
    </div>
  );
}
