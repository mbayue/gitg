import FA2Layout from 'graphology-layout-forceatlas2';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import Sigma from 'sigma';
import {
  buildDisplayGraph,
  defaultGraphFilter,
  edgesByKey,
  type GraphFilter,
  highlightSets,
  isEdgeVisible,
  isNodeVisible,
  nodesByKey,
  type ParsedGraph,
  type SigmaEdgeAttrs,
  type SigmaNodeAttrs,
} from './data';
import { useGraphUiStore } from './store';

/**
 * The live Sigma.js WebGL renderer (sibling entrypoint: `sigma` crashes in
 * non-DOM runtimes, so this file stays out of the pure module entry).
 *
 * Lifecycle: the display graph is built fresh inside the effect on every
 * mount (ring coordinates paint frame 1), so React 19 Strict Mode's
 * mount-cleanup-mount sequence never reuses a cleared instance; cleanup
 * only kills Sigma. A bounded ForceAtlas2 pass refines off the critical
 * path (skipped under reduced motion). Highlight sets are computed once
 * per hover/focus change; reducers do O(1) lookups per frame.
 */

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

type SigmaHost = HTMLDivElement & { __gitgSigma?: Sigma<SigmaNodeAttrs, SigmaEdgeAttrs> };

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

  const byKey = useMemo(() => nodesByKey(graph.nodes), [graph]);
  const edgeByKey = useMemo(() => edgesByKey(graph.edges), [graph]);
  const visibleCount = useMemo(
    () => graph.nodes.filter((node) => isNodeVisible(node, filter)).length,
    [graph, filter],
  );

  // Highlight sets are computed once per state change, not per frame.
  const highlight = useMemo(
    () => highlightSets(graph, { hoveredNodeId, selectedNodeId, focusedIds }),
    [graph, hoveredNodeId, selectedNodeId, focusedIds],
  );

  // Reducer state lives in refs so frame callbacks never stale-close.
  const visualRef = useRef({ highlight, filter });
  visualRef.current = { highlight, filter };

  useEffect(() => {
    const container = containerRef.current as SigmaHost | null;
    if (container === null) return;

    const display = buildDisplayGraph(graph);
    const sigma = new Sigma<SigmaNodeAttrs, SigmaEdgeAttrs>(display, container, {
      settings: { allowInvalidContainer: true },
      nodeReducer: (key, data, _attrs) => {
        const visual = visualRef.current;
        const stored = byKey.get(key);
        if (stored === undefined || !isNodeVisible(stored, visual.filter)) {
          return { ...data, visibility: 'hidden' };
        }
        if (!visual.highlight.active) return data;
        if (!visual.highlight.nodes.has(key)) {
          return { ...data, color: faded(data.color), label: '' };
        }
        return { ...data, size: data.size + 2 };
      },
      edgeReducer: (key, data, _attrs) => {
        const visual = visualRef.current;
        const storedEdge = edgeByKey.get(key);
        if (storedEdge === undefined || !isEdgeVisible(storedEdge, visual.filter, byKey)) {
          return { ...data, visibility: 'hidden' };
        }
        if (!visual.highlight.active) return data;
        if (!visual.highlight.edges.has(key)) return { ...data, color: faded(data.color) };
        return data;
      },
    });
    sigmaRef.current = sigma;
    container.__gitgSigma = sigma;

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
    if (!reducedMotion() && display.order > 1 && display.order <= 4000) {
      timer = setTimeout(() => {
        try {
          FA2Layout.assign(display, {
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
      delete container.__gitgSigma;
    };
  }, [graph, byKey, edgeByKey, selectNode, setHovered, onSelect]);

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
