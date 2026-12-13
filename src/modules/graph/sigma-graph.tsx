import ForceAtlas2 from 'graphology-layout-forceatlas2';
import FA2WorkerLayout from 'graphology-layout-forceatlas2/worker';
import { forwardRef, type ReactNode, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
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
import {
  complexityRange,
  DEFAULT_OVERLAY,
  type GraphOverlay,
  overlayNodeColor,
  overlayNodeSize,
} from './overlay';
import { useGraphUiStore } from './store';

/**
 * The live Sigma.js WebGL renderer (sibling entrypoint: `sigma` crashes in
 * non-DOM runtimes, so this file stays out of the pure module entry).
 *
 * Lifecycle: the display graph is built fresh inside the effect on every
 * mount (ring coordinates paint frame 1), so React 19 Strict Mode's
 * mount-cleanup-mount sequence never reuses a cleared instance; cleanup
 * kills Sigma and the ForceAtlas2 worker supervisor. When reduced motion
 * is off, positions refine off-thread in a bounded settle window (and
 * briefly again after a node drag, so neighbours spring toward it).
 * Highlight sets are computed once per hover/focus change; reducers do
 * O(1) lookups per frame.
 */

function reducedMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** Imperative camera controls exposed to the workspace toolbar. */
export interface GraphCameraHandle {
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly fitView: () => void;
  readonly focusNodes: (nodeIds: readonly string[]) => void;
  readonly flyToNode: (nodeId: string) => void;
}

type SigmaHost = HTMLDivElement & { __gitgSigma?: Sigma<SigmaNodeAttrs, SigmaEdgeAttrs> };

const FA2_SETTLE_MS = 1500;
const FA2_DRAG_SETTLE_MS = 600;

export const SigmaGraph = forwardRef<
  GraphCameraHandle,
  {
    readonly graph: ParsedGraph;
    readonly filter?: GraphFilter;
    readonly overlay?: GraphOverlay;
    /** Fired on node click and empty-canvas click, beside the UI store. */
    readonly onSelect?: (nodeId: string | null) => void;
  }
>(function SigmaGraph(
  { graph, filter = defaultGraphFilter(), overlay = DEFAULT_OVERLAY, onSelect },
  ref,
): ReactNode {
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
  const range = useMemo(() => complexityRange(graph.nodes), [graph]);

  // Highlight sets are computed once per state change, not per frame.
  const highlight = useMemo(
    () => highlightSets(graph, { hoveredNodeId, selectedNodeId, focusedIds }),
    [graph, hoveredNodeId, selectedNodeId, focusedIds],
  );

  // Reducer state lives in refs so frame callbacks never stale-close.
  const visualRef = useRef({ highlight, filter, theme, selectedNodeId, overlay, range });
  visualRef.current = { highlight, filter, theme, selectedNodeId, overlay, range };

  useImperativeHandle(ref, () => {
    const cameraDuration = (): number => (reducedMotion() ? 0 : 450);
    const frameNodes = (keys: readonly string[]): void => {
      const sigma = sigmaRef.current;
      if (sigma === null || keys.length === 0) return;
      const display = sigma.getGraph();
      const bboxOf = (candidateKeys: readonly string[]) => {
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let found = false;
        for (const key of candidateKeys) {
          if (!display.hasNode(key)) continue;
          const { x, y } = display.getNodeAttributes(key);
          found = true;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        return found ? { minX, minY, maxX, maxY } : null;
      };
      const target = bboxOf(keys);
      if (target === null) return;
      const full = bboxOf(display.nodes());
      const fullW = full === null ? 0 : full.maxX - full.minX;
      const fullH = full === null ? 0 : full.maxY - full.minY;
      const w = target.maxX - target.minX;
      const h = target.maxY - target.minY;
      const scale = Math.max(fullW > 0 ? w / fullW : 0, fullH > 0 ? h / fullH : 0);
      const ratio = Math.min(1, Math.max(0.05, scale * 1.15));
      void sigma
        .getCamera()
        .animate(
          { x: (target.minX + target.maxX) / 2, y: (target.minY + target.maxY) / 2, ratio },
          { duration: cameraDuration(), easing: 'cubicOut' },
        )
        .catch(() => undefined);
    };
    const visibleKeys = (): string[] =>
      graph.nodes.filter((node) => isNodeVisible(node, filter)).map((node) => node.key);
    return {
      zoomIn: () => {
        void sigmaRef.current
          ?.getCamera()
          .zoomIn({ factor: 1.4, duration: reducedMotion() ? 0 : 250, easing: 'cubicOut' })
          .catch(() => undefined);
      },
      zoomOut: () => {
        void sigmaRef.current
          ?.getCamera()
          .zoomOut({ factor: 1.4, duration: reducedMotion() ? 0 : 250, easing: 'cubicOut' })
          .catch(() => undefined);
      },
      fitView: () => frameNodes(visibleKeys()),
      focusNodes: (nodeIds) => {
        if (nodeIds.length === 1 && nodeIds[0] !== undefined) {
          frameNodes([nodeIds[0]]);
          return;
        }
        frameNodes(nodeIds.length > 0 ? nodeIds : visibleKeys());
      },
      flyToNode: (nodeId) => {
        const sigma = sigmaRef.current;
        if (sigma === null) return;
        const display = sigma.getGraph();
        if (!display.hasNode(nodeId)) return;
        const { x, y } = display.getNodeAttributes(nodeId);
        const ratio = Math.min(sigma.getCamera().ratio, 0.3);
        void sigma
          .getCamera()
          .animate({ x, y, ratio }, { duration: cameraDuration(), easing: 'cubicOut' })
          .catch(() => undefined);
      },
    };
  }, [graph, filter]);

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
        const baseColor = overlayNodeColor(stored, visual.overlay, visual.theme, visual.range);
        const baseSize = overlayNodeSize(stored, visual.overlay, visual.range);
        if (visual.highlight.active && !visual.highlight.nodes.has(key)) {
          return {
            ...data,
            ...themed,
            color: fadedColor(baseColor, visual.theme),
            size: baseSize,
            label: '',
          };
        }
        if (key === visual.selectedNodeId) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: baseSize + 1.5,
            labelVisibility: 'visible',
            backdropVisibility: 'visible',
          };
        }
        if (visual.highlight.active) {
          return { ...data, ...themed, color: baseColor, size: baseSize + 1 };
        }
        return { ...data, ...themed, color: baseColor, size: baseSize };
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

    // Bounded off-thread refinement; reduced motion keeps the rings. The
    // supervisor loops until stopped, so every start arms a settle timer
    // that stops it cleanly. A drag pins its node and stops the layout;
    // dropping it releases the pin and re-runs briefly so neighbours
    // spring toward the new position.
    const fa2Settings = {
      barnesHutOptimize: display.order > 250,
      scalingRatio: 18,
      gravity: 0.6,
      strongGravityMode: false,
      adjustSizes: true,
      slowDown: 2,
    };
    let layout: InstanceType<typeof FA2WorkerLayout> | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let syncFallbackDone = false;
    // The supervisor loops until stopped; cap iterations by counting one
    // outputReducer pass per worker reply (~100 rounds), whichever of the
    // iteration cap or the settle timer fires first.
    let nodeCalls = 0;
    let iterations = 0;
    let pinnedDragged: string[] = [];
    const releasePinned = (): void => {
      for (const key of pinnedDragged) {
        if (display.hasNode(key)) display.setNodeAttribute(key, 'fixed', false);
      }
      pinnedDragged = [];
    };
    const startLayout = (
      settleMs: number,
      options?: { readonly refitIfPristine?: boolean; readonly onSettle?: () => void },
    ): void => {
      if (reducedMotion() || display.order <= 1 || display.order > 10_000) return;
      try {
        layout ??= new FA2WorkerLayout(display, {
          settings: fa2Settings,
          outputReducer: (_key, attributes) => {
            nodeCalls += 1;
            if (nodeCalls >= display.order) {
              nodeCalls = 0;
              iterations += 1;
              if (iterations >= 100) layout?.stop();
            }
            return attributes;
          },
        });
        nodeCalls = 0;
        iterations = 0;
        layout.stop();
        layout.start();
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          layout?.stop();
          options?.onSettle?.();
          sigma.refresh();
          // The layout may have outgrown the frame-1 fit; refit only when
          // the user has not touched the camera yet.
          if (options?.refitIfPristine === true) {
            const camera = sigma.getCamera();
            if (camera.x === 0 && camera.y === 0 && camera.ratio === 1 && camera.angle === 0) {
              void camera.reset({ duration: 0 }).catch(() => undefined);
            }
          }
        }, settleMs);
      } catch {
        options?.onSettle?.();
        // Worker unavailable: one bounded synchronous pass, then rings stay.
        if (!syncFallbackDone) {
          syncFallbackDone = true;
          try {
            ForceAtlas2.assign(display, { iterations: 60, settings: fa2Settings });
            sigma.refresh();
          } catch {
            // Keep the deterministic ring layout.
          }
        }
      }
    };
    if (!reducedMotion() && display.order > 1) {
      startLayout(FA2_SETTLE_MS, { refitIfPristine: true });
    }

    sigma.on('nodeDragStart', ({ node, allDraggedNodes }) => {
      layout?.stop();
      clearTimeout(settleTimer);
      releasePinned();
      pinnedDragged = [node, ...allDraggedNodes];
      for (const dragged of pinnedDragged) {
        if (display.hasNode(dragged)) display.setNodeAttribute(dragged, 'fixed', true);
      }
    });
    sigma.on('nodeDragEnd', () => {
      if (reducedMotion()) {
        releasePinned();
        return;
      }
      // Keep the dropped node pinned through the brief spring settle so
      // neighbours react to where it was dropped; release when it stops.
      startLayout(FA2_DRAG_SETTLE_MS, { onSettle: releasePinned });
    });

    return () => {
      clearTimeout(settleTimer);
      try {
        layout?.kill();
      } catch {
        // A half-started supervisor must never block unmount.
      }
      layout = null;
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
    void overlay;
    sigmaRef.current?.refresh();
  }, [hoveredNodeId, selectedNodeId, focusedIds, filter, theme, overlay]);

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
});
