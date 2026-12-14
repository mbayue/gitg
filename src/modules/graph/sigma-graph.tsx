import ForceAtlas2 from 'graphology-layout-forceatlas2';
import FA2WorkerLayout from 'graphology-layout-forceatlas2/worker';
import {
  forwardRef,
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';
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
  framedCameraTarget,
  type GraphFilter,
  highlightSets,
  isEdgeVisible,
  isNodeVisible,
  isPristineCameraState,
  minNodeSizeForScale,
  neighborsOf,
  nodesByKey,
  type ParsedGraph,
  type RingCoordinate,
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

/** Coordinates in Sigma's `[0, 1] x [0, 1]` framed space for one node key. */
function framedPoint(
  sigma: Sigma<SigmaNodeAttrs, SigmaEdgeAttrs>,
  key: string,
): RingCoordinate | null {
  const displayData = sigma.getNodeDisplayData(key);
  if (
    displayData !== undefined &&
    Number.isFinite(displayData.x) &&
    Number.isFinite(displayData.y)
  ) {
    return { x: displayData.x, y: displayData.y };
  }
  const display = sigma.getGraph();
  if (!display.hasNode(key)) return null;
  const framed = sigma.graphToFramedGraph(display.getNodeAttributes(key));
  return Number.isFinite(framed.x) && Number.isFinite(framed.y) ? framed : null;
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
/** Main-thread layout budget when Web Workers are unavailable, sliced per frame. */
const FALLBACK_LAYOUT_ITERATIONS = 60;
const FALLBACK_ITERATIONS_PER_FRAME = 3;
const STAGE_PADDING_PX = 48;
/** Drawn radius floor for focused/selected nodes, in CSS pixels. */
const FOCUSED_MIN_NODE_PX = 4;
const SELECTED_MIN_NODE_PX = 5;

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
  const manualFlightNodeRef = useRef<string | null>(null);
  // Callers often pass an inline arrow; reading it through a ref keeps the
  // renderer from being torn down and rebuilt on every parent render.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const frameNodes = useCallback((keys: readonly string[], durationMs: number): void => {
    const sigma = sigmaRef.current;
    if (sigma === null || keys.length === 0) return;
    const points: RingCoordinate[] = [];
    for (const key of keys) {
      const point = framedPoint(sigma, key);
      if (point !== null) points.push(point);
    }
    const { width, height } = sigma.getDimensions();
    const usableWidth = Math.max(1, width - STAGE_PADDING_PX * 2);
    const usableHeight = Math.max(1, height - STAGE_PADDING_PX * 2);
    const target = framedCameraTarget(points, usableWidth / usableHeight);
    if (target === null) return;
    const camera = sigma.getCamera();
    void camera
      .animate(
        { x: target.x, y: target.y, ratio: camera.getBoundedRatio(target.ratio) },
        { duration: durationMs, easing: 'cubicOut' },
      )
      .catch(() => undefined);
  }, []);

  useImperativeHandle(ref, () => {
    const cameraDuration = (): number => (reducedMotion() ? 0 : 450);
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
      fitView: () => {
        const sigma = sigmaRef.current;
        if (sigma === null) return;
        const visible = visibleKeys();
        if (visible.length === graph.nodes.length) {
          void sigma
            .getCamera()
            .reset({ duration: cameraDuration(), easing: 'cubicOut' })
            .catch(() => undefined);
          return;
        }
        frameNodes(visible, cameraDuration());
      },
      focusNodes: (nodeIds) => {
        if (nodeIds.length === 1 && nodeIds[0] !== undefined) {
          frameNodes([nodeIds[0]], cameraDuration());
          return;
        }
        frameNodes(nodeIds.length > 0 ? nodeIds : visibleKeys(), cameraDuration());
      },
      flyToNode: (nodeId) => {
        const sigma = sigmaRef.current;
        if (sigma === null) return;
        const point = framedPoint(sigma, nodeId);
        if (point === null) return;
        if (visualRef.current.selectedNodeId !== nodeId) {
          manualFlightNodeRef.current = nodeId;
        }
        const camera = sigma.getCamera();
        const ratio = camera.getBoundedRatio(Math.min(camera.ratio, 0.35));
        void camera
          .animate(
            { x: point.x, y: point.y, ratio },
            { duration: cameraDuration(), easing: 'cubicOut' },
          )
          .catch(() => undefined);
      },
    };
  }, [graph, filter, frameNodes]);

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
        stagePadding: STAGE_PADDING_PX,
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
          labelColor: visual.theme === 'dark' ? '#eef5f6' : '#0f1d24',
          labelSize: 12,
          labelFont: '"Inter Variable", Inter, system-ui, sans-serif',
          labelPosition: 'below' as const,
          backdropColor: visual.theme === 'dark' ? '#0c1b26' : '#ffffff',
          backdropBorderColor:
            visual.theme === 'dark' ? 'rgba(45, 212, 191, 0.55)' : 'rgba(15, 118, 110, 0.45)',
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
        // Focused/selected nodes keep a legible drawn radius even when the
        // framing leaves the camera zoomed out on a small stage: Sigma
        // floors node size at `minNodeSize` in positions units, and
        // `scaleSize(1)` is the px cost of one unit at the live camera.
        const pxPerUnit = sigmaRef.current?.scaleSize(1) ?? 0;
        if (key === visual.selectedNodeId) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: Math.max(baseSize + 1.5, minNodeSizeForScale(SELECTED_MIN_NODE_PX, pxPerUnit)),
            labelVisibility: 'visible',
            backdropVisibility: 'visible',
          };
        }
        if (visual.highlight.active) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: Math.max(baseSize + 1, minNodeSizeForScale(FOCUSED_MIN_NODE_PX, pxPerUnit)),
          };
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
      onSelectRef.current?.(node);
    });
    sigma.on('clickStage', () => {
      selectNode(null);
      clearFocus();
      onSelectRef.current?.(null);
    });

    // Bounded off-thread refinement; reduced motion keeps the rings. The
    // supervisor loops until stopped, so every start arms a settle timer
    // that stops it cleanly. A drag pins its node and stops the layout;
    // dropping it releases the pin and re-runs briefly so neighbours
    // spring toward the new position.
    const fa2Settings = {
      barnesHutOptimize: true,
      scalingRatio: 18,
      gravity: 0.6,
      strongGravityMode: false,
      adjustSizes: true,
      slowDown: 2,
    };
    let layout: InstanceType<typeof FA2WorkerLayout> | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let syncFallbackDone = false;
    let fallbackFrame: number | undefined;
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
            if (isPristineCameraState(camera)) {
              void camera.reset({ duration: 0 }).catch(() => undefined);
            }
          }
        }, settleMs);
      } catch {
        options?.onSettle?.();
        // Worker unavailable: the same bounded pass on the main thread, but
        // in small per-frame slices so it never blocks input; rings stay if
        // that fails too.
        if (!syncFallbackDone) {
          syncFallbackDone = true;
          let remaining = FALLBACK_LAYOUT_ITERATIONS;
          const step = (): void => {
            try {
              ForceAtlas2.assign(display, {
                iterations: FALLBACK_ITERATIONS_PER_FRAME,
                settings: fa2Settings,
              });
              sigma.refresh();
            } catch {
              return;
            }
            remaining -= FALLBACK_ITERATIONS_PER_FRAME;
            if (remaining > 0) fallbackFrame = requestAnimationFrame(step);
          };
          fallbackFrame = requestAnimationFrame(step);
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
      if (fallbackFrame !== undefined) cancelAnimationFrame(fallbackFrame);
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
  }, [graph, byKey, edgeByKey, selectNode, setHovered, clearFocus]);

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
  // selection changes (canvas click or Inspector neighbor click), unless an
  // explicit `flyToNode` flight already centered that selection; reduced motion
  // settles instantly. Missing display data is a graceful no-op.
  useEffect(() => {
    if (selectedNodeId === null) {
      manualFlightNodeRef.current = null;
      return;
    }
    if (manualFlightNodeRef.current === selectedNodeId) {
      manualFlightNodeRef.current = null;
      return;
    }
    manualFlightNodeRef.current = null;
    const sigma = sigmaRef.current;
    if (sigma === null || !sigma.getGraph().hasNode(selectedNodeId)) return;
    const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
    frameNodes([selectedNodeId, ...incoming, ...outgoing], reducedMotion() ? 0 : 250);
  }, [selectedNodeId, graph, frameNodes]);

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
