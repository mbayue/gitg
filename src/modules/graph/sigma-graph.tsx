import FA2Layout from 'graphology-layout-forceatlas2';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import Sigma from 'sigma';
import { DEFAULT_EDGE_PRIMITIVES, DEFAULT_PRIMITIVES } from 'sigma/primitives';
import { extremityArrow } from 'sigma/rendering';
import { useThemeStore } from '@/modules/theme';
import {
  buildDisplayGraph,
  defaultGraphFilter,
  edgeBaseColor,
  edgeBaseSize,
  edgesByKey,
  fadedColor,
  type GraphFilter,
  highlightSets,
  isEdgeVisible,
  isNodeVisible,
  neighborsOf,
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
  const clearFocus = useGraphUiStore((state) => state.clearFocus);
  const theme = useThemeStore((state) => state.theme);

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
  const visualRef = useRef({ highlight, filter, theme, selectedNodeId });
  visualRef.current = { highlight, filter, theme, selectedNodeId };

  useEffect(() => {
    const container = containerRef.current as SigmaHost | null;
    if (container === null) return;

    const display = buildDisplayGraph(graph);
    const sigma = new Sigma<SigmaNodeAttrs, SigmaEdgeAttrs>(display, container, {
      settings: {
        allowInvalidContainer: true,
        enableNodeDrag: true,
        labelRenderedSizeThreshold: 3,
        labelDensity: 0.7,
        minEdgeThickness: 1,
        stagePadding: 48,
      },
      primitives: {
        ...DEFAULT_PRIMITIVES,
        edges: {
          ...DEFAULT_EDGE_PRIMITIVES,
          extremities: [extremityArrow()],
          defaultHead: 'arrow',
        },
      },
      nodeReducer: (key, data, _attrs) => {
        const visual = visualRef.current;
        const stored = byKey.get(key);
        if (stored === undefined || !isNodeVisible(stored, visual.filter)) {
          return { ...data, visibility: 'hidden' };
        }
        const themed = {
          labelColor: visual.theme === 'dark' ? '#e9f1f2' : '#17181a',
          labelSize: 11,
          labelPosition: 'below' as const,
          backdropColor: visual.theme === 'dark' ? '#10222d' : '#ffffff',
          backdropBorderColor:
            visual.theme === 'dark' ? 'rgba(45, 212, 191, 0.45)' : 'rgba(15, 118, 110, 0.35)',
          backdropBorderWidth: 1,
          backdropCornerRadius: 6,
          backdropPadding: 6,
        };
        if (visual.highlight.active && !visual.highlight.nodes.has(key)) {
          return { ...data, ...themed, color: fadedColor(data.color, visual.theme), label: '' };
        }
        if (key === visual.selectedNodeId) {
          return {
            ...data,
            ...themed,
            size: data.size + 1.5,
            labelVisibility: 'visible',
            backdropVisibility: 'visible',
          };
        }
        if (visual.highlight.active) {
          return { ...data, ...themed, size: data.size + 1 };
        }
        return { ...data, ...themed };
      },
      edgeReducer: (key, data, _attrs) => {
        const visual = visualRef.current;
        const storedEdge = edgeByKey.get(key);
        if (storedEdge === undefined || !isEdgeVisible(storedEdge, visual.filter, byKey)) {
          return { ...data, visibility: 'hidden' };
        }
        const type = storedEdge.attributes.type;
        const baseColor = edgeBaseColor(type, visual.theme);
        const baseSize = edgeBaseSize(type);
        if (!visual.highlight.active) return { ...data, color: baseColor, size: baseSize };
        if (!visual.highlight.edges.has(key)) {
          return { ...data, color: fadedColor(baseColor, visual.theme), size: baseSize };
        }
        return {
          ...data,
          color: visual.theme === 'dark' ? '#2dd4bf' : '#0f766e',
          size: 2.0,
        };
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
      clearFocus();
      onSelect?.(null);
    });

    // Bounded off-critical-path refinement; reduced motion keeps the rings.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!reducedMotion() && display.order > 1 && display.order <= 4000) {
      timer = setTimeout(() => {
        try {
          FA2Layout.assign(display, {
            iterations: 60,
            settings: {
              barnesHutOptimize: display.order > 250,
              scalingRatio: 18,
              gravity: 0.6,
              strongGravityMode: false,
              adjustSizes: true,
              slowDown: 2,
            },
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
  }, [graph, byKey, edgeByKey, selectNode, setHovered, clearFocus, onSelect]);

  useEffect(() => {
    // Refresh is the point: selection, hover, focus and filter changes all
    // repaint through the reducers, which read the mirrored visual state.
    void hoveredNodeId;
    void selectedNodeId;
    void focusedIds;
    void filter;
    void theme;
    sigmaRef.current?.refresh();
  }, [hoveredNodeId, selectedNodeId, focusedIds, filter, theme]);

  // Smoothly frame the selected node and its immediate neighborhood whenever
  // selection changes (canvas click or Inspector neighbor click); reduced
  // motion settles instantly. Missing display data is a graceful no-op.
  useEffect(() => {
    const sigma = sigmaRef.current;
    if (sigma === null || selectedNodeId === null) return;
    const display = sigma.getGraph();
    if (!display.hasNode(selectedNodeId)) return;
    const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
    const focusKeys = [selectedNodeId, ...incoming, ...outgoing];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const key of focusKeys) {
      if (!display.hasNode(key)) continue;
      const x = Number(display.getNodeAttribute(key, 'x'));
      const y = Number(display.getNodeAttribute(key, 'y'));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (!Number.isFinite(minX)) return;
    let fullMinX = Number.POSITIVE_INFINITY;
    let fullMaxX = Number.NEGATIVE_INFINITY;
    let fullMinY = Number.POSITIVE_INFINITY;
    let fullMaxY = Number.NEGATIVE_INFINITY;
    for (const key of display.nodes()) {
      const x = Number(display.getNodeAttribute(key, 'x'));
      const y = Number(display.getNodeAttribute(key, 'y'));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      fullMinX = Math.min(fullMinX, x);
      fullMaxX = Math.max(fullMaxX, x);
      fullMinY = Math.min(fullMinY, y);
      fullMaxY = Math.max(fullMaxY, y);
    }
    const focusSpan = Math.max(maxX - minX, maxY - minY);
    const fullSpan = Math.max(fullMaxX - fullMinX, fullMaxY - fullMinY);
    const camera = sigma.getCamera();
    const targetRatio =
      fullSpan > 0 && Number.isFinite(fullSpan)
        ? Math.min(1, Math.max(0.3, focusSpan / fullSpan))
        : camera.ratio;
    void camera.animate(
      {
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        ratio: camera.getBoundedRatio(targetRatio),
      },
      { duration: reducedMotion() ? 0 : 250 },
    );
  }, [selectedNodeId, graph]);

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
