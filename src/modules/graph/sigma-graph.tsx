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
import { communityMap, mapLandmarks, neighborMap, prominentLinks } from './community-map';
import {
  buildDisplayGraph,
  defaultGraphFilter,
  edgeBaseColor,
  edgeBaseSize,
  edgesByKey,
  fadedColor,
  framedCameraTarget,
  type GraphFilter,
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
import {
  type BlastRadiusAnalysis,
  computeGraphVisualState,
  computeLayeredCoordinates,
  DIRECTIONAL_COLORS,
  isEdgeInScope,
  resolveTraceHighlights,
  type TraceHighlights,
  traceShortestPaths,
} from './trace';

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
 * Highlight sets and shortest-chain edge sets are computed once per state
 * change; reducers do O(1) lookups per frame.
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
const STAGE_PADDING_PX = 56;
/** Drawn radius floor for focused/selected nodes, in CSS pixels. */
const FOCUSED_MIN_NODE_PX = 4;
const SELECTED_MIN_NODE_PX = 5.5;
const TRACE_MIN_NODE_PX = 5;

const EMPTY_TRACE: TraceHighlights = {
  activeChain: null,
  primaryNodes: new Set(),
  primaryEdges: new Set(),
  altNodes: new Set(),
  altEdges: new Set(),
  ancestorNodes: new Set(),
  stepByNode: new Map(),
};

export const SigmaGraph = forwardRef<
  GraphCameraHandle,
  {
    readonly graph: ParsedGraph;
    readonly filter?: GraphFilter;
    readonly overlay?: GraphOverlay;
    readonly blastAnalysis?: BlastRadiusAnalysis | null;
    readonly tracedChains?: readonly (readonly string[])[];
    /** Fired on node click and empty-canvas click, beside the UI store. */
    readonly onSelect?: (nodeId: string | null) => void;
    /** Fired when clicking a downstream node in blast-radius mode to pin its chain. */
    readonly onTraceNode?: (nodeId: string) => void;
  }
>(function SigmaGraph(
  {
    graph,
    filter = defaultGraphFilter(),
    overlay = DEFAULT_OVERLAY,
    blastAnalysis = null,
    tracedChains = [],
    onSelect,
    onTraceNode,
  },
  ref,
): ReactNode {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sigmaRef = useRef<Sigma<SigmaNodeAttrs, SigmaEdgeAttrs> | null>(null);
  const layoutStopRef = useRef<(() => void) | null>(null);
  const savedMapCoordsRef = useRef<Map<string, RingCoordinate> | null>(null);
  const layersAppliedRef = useRef(false);

  const selectedNodeId = useGraphUiStore((state) => state.selectedNodeId);
  const hoveredNodeId = useGraphUiStore((state) => state.hoveredNodeId);
  const focusedIds = useGraphUiStore((state) => state.focusedIds);
  const scope = useGraphUiStore((state) => state.scope);
  const impactLayout = useGraphUiStore((state) => state.impactLayout);
  const tracedTargetId = useGraphUiStore((state) => state.tracedTargetId);
  const activePathIndex = useGraphUiStore((state) => state.activePathIndex);
  const activeCommunities = useGraphUiStore((state) => state.activeCommunities);
  const selectNode = useGraphUiStore((state) => state.selectNode);
  const setHovered = useGraphUiStore((state) => state.setHovered);
  const clearFocus = useGraphUiStore((state) => state.clearFocus);
  const theme = useThemeStore((state) => state.theme);

  const byKey = useMemo(() => nodesByKey(graph.nodes), [graph]);
  const edgeByKey = useMemo(() => edgesByKey(graph.edges), [graph]);
  const range = useMemo(() => complexityRange(graph.nodes), [graph]);

  const activeCommunitySet = useMemo(
    () => (activeCommunities === null ? null : new Set(activeCommunities)),
    [activeCommunities],
  );

  // Split pinned vs hover-preview trace so hover previews never re-trigger
  // framing effects, imperative handles, or DOM attribute serialization.
  const pinnedTrace = useMemo(() => {
    if (scope === 'impact' && tracedTargetId !== null && tracedChains.length > 0) {
      return resolveTraceHighlights(graph, tracedChains, activePathIndex);
    }
    return EMPTY_TRACE;
  }, [scope, tracedTargetId, tracedChains, activePathIndex, graph]);

  // Live hover preview trace in impact mode when no target is pinned yet.
  const previewTraceChains = useMemo(() => {
    if (
      scope !== 'impact' ||
      tracedTargetId !== null ||
      blastAnalysis === null ||
      hoveredNodeId === null ||
      hoveredNodeId === selectedNodeId ||
      !blastAnalysis.depths.has(hoveredNodeId)
    ) {
      return [];
    }
    return traceShortestPaths(graph, blastAnalysis, hoveredNodeId, 4, byKey);
  }, [scope, tracedTargetId, blastAnalysis, hoveredNodeId, selectedNodeId, graph, byKey]);

  const effectiveTrace = useMemo(() => {
    if (pinnedTrace !== EMPTY_TRACE) return pinnedTrace;
    if (previewTraceChains.length > 0) {
      return resolveTraceHighlights(graph, previewTraceChains, 0);
    }
    return EMPTY_TRACE;
  }, [pinnedTrace, previewTraceChains, graph]);

  const baseScopeNodes = useMemo((): ReadonlySet<string> | null => {
    if (scope === 'near' && selectedNodeId !== null) {
      const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
      return new Set([selectedNodeId, ...incoming, ...outgoing]);
    }
    if (scope === 'impact' && blastAnalysis !== null && blastAnalysis.depths.size > 0) {
      const scoped = new Set(blastAnalysis.depths.keys());
      for (const id of pinnedTrace.ancestorNodes) scoped.add(id);
      return scoped;
    }
    return null;
  }, [graph, scope, selectedNodeId, blastAnalysis, pinnedTrace.ancestorNodes]);

  const visualState = useMemo(
    () =>
      computeGraphVisualState(graph, {
        scope,
        selectedNodeId,
        hoveredNodeId,
        focusedIds,
        blastAnalysis,
        trace: effectiveTrace,
      }),
    [graph, scope, selectedNodeId, hoveredNodeId, focusedIds, blastAnalysis, effectiveTrace],
  );

  const isNodeShown = useCallback(
    (key: string): boolean => {
      const stored = byKey.get(key);
      if (stored === undefined || !isNodeVisible(stored, filter)) return false;
      if (baseScopeNodes !== null && !baseScopeNodes.has(key)) return false;
      if (
        activeCommunitySet !== null &&
        stored.attributes.kind === 'file' &&
        key !== selectedNodeId &&
        (stored.attributes.community === undefined ||
          !activeCommunitySet.has(stored.attributes.community))
      ) {
        return false;
      }
      return true;
    },
    [byKey, filter, baseScopeNodes, activeCommunitySet, selectedNodeId],
  );
  const isNodeShownRef = useRef(isNodeShown);
  isNodeShownRef.current = isNodeShown;

  const focusedNodesAttr = useMemo(
    () => (baseScopeNodes === null ? focusedIds.join(',') : [...baseScopeNodes].sort().join(',')),
    [baseScopeNodes, focusedIds],
  );

  const visibleCount = useMemo(() => {
    let count = 0;
    for (const node of graph.nodes) {
      if (isNodeShown(node.key)) count += 1;
    }
    return count;
  }, [graph.nodes, isNodeShown]);

  const layeredLayout = useMemo(() => {
    if (scope === 'near' && selectedNodeId !== null) {
      const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
      const visible = (id: string) => {
        const node = byKey.get(id);
        return node !== undefined && isNodeVisible(node, filter);
      };
      return {
        coordinates: neighborMap(
          selectedNodeId,
          [...outgoing].filter(visible),
          [...incoming].filter(visible),
        ),
        columns: [],
      };
    }
    if (scope !== 'impact' || impactLayout !== 'layers' || blastAnalysis === null) return null;
    return computeLayeredCoordinates(graph, blastAnalysis, filter);
  }, [scope, impactLayout, blastAnalysis, graph, filter, selectedNodeId, byKey]);

  const prominent = useMemo(
    () =>
      scope === 'all'
        ? new Set([
            ...prominentLinks(visualState.incomingNodes, byKey),
            ...prominentLinks(visualState.outgoingNodes, byKey),
          ])
        : null,
    [scope, visualState, byKey],
  );

  // Reducer state lives in refs so frame callbacks never stale-close.
  const visualRef = useRef({
    visualState,
    prominent,
    filter,
    theme,
    selectedNodeId,
    hoveredNodeId,
    overlay,
    range,
    activeCommunitySet,
    scope,
    tracedTargetId,
    blastAnalysis,
  });
  visualRef.current = {
    visualState,
    prominent,
    filter,
    theme,
    selectedNodeId,
    hoveredNodeId,
    overlay,
    range,
    activeCommunitySet,
    scope,
    tracedTargetId,
    blastAnalysis,
  };
  const manualFlightNodeRef = useRef<string | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onTraceNodeRef = useRef(onTraceNode);
  onTraceNodeRef.current = onTraceNode;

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
    const cameraDuration = (): number => (reducedMotion() ? 0 : 400);
    const visibleKeys = (): string[] =>
      graph.nodes.filter((node) => isNodeShown(node.key)).map((node) => node.key);
    return {
      zoomIn: () => {
        void sigmaRef.current
          ?.getCamera()
          .zoomIn({ factor: 1.4, duration: reducedMotion() ? 0 : 220, easing: 'cubicOut' })
          .catch(() => undefined);
      },
      zoomOut: () => {
        void sigmaRef.current
          ?.getCamera()
          .zoomOut({ factor: 1.4, duration: reducedMotion() ? 0 : 220, easing: 'cubicOut' })
          .catch(() => undefined);
      },
      fitView: () => {
        const sigma = sigmaRef.current;
        if (sigma === null) return;
        const visible = visibleKeys();
        if (
          visible.length === graph.nodes.length &&
          visualRef.current.scope === 'all' &&
          visualRef.current.activeCommunitySet === null
        ) {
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
        if (
          graph.nodes.length > 100 &&
          visualRef.current.selectedNodeId !== nodeId &&
          visualRef.current.scope === 'all'
        ) {
          const { incoming, outgoing } = neighborsOf(graph, nodeId);
          frameNodes([nodeId, ...incoming, ...outgoing], cameraDuration());
          return;
        }
        const camera = sigma.getCamera();
        const ratio = camera.getBoundedRatio(
          Math.min(camera.ratio, graph.nodes.length > 100 ? 0.5 : 0.35),
        );
        void camera
          .animate(
            { x: point.x, y: point.y, ratio },
            { duration: cameraDuration(), easing: 'cubicOut' },
          )
          .catch(() => undefined);
      },
    };
  }, [graph, isNodeShown, frameNodes]);

  useEffect(() => {
    const container = containerRef.current as SigmaHost | null;
    if (container === null) return;

    const display = buildDisplayGraph(graph);
    const dense = display.order > 100;
    const landmarks = dense ? mapLandmarks(graph) : null;
    let compact = container.clientWidth < 600;
    if (dense) {
      const positions = communityMap(graph.nodes);
      display.updateEachNodeAttributes((key, attrs) => ({ ...attrs, ...positions.get(key) }), {
        attributes: ['x', 'y'],
      });
    }
    const sigma = new Sigma<SigmaNodeAttrs, SigmaEdgeAttrs>(display, container, {
      settings: {
        allowInvalidContainer: true,
        enableNodeDrag: true,
        itemSizesReference: 'screen',
        labelRenderedSizeThreshold: dense ? 8 : 3,
        labelDensity: dense ? 0.32 : 0.72,
        minEdgeThickness: 0.45,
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
        if (visual.visualState.scopeNodes !== null && !visual.visualState.scopeNodes.has(key)) {
          return { ...data, visibility: 'hidden' };
        }
        if (
          visual.activeCommunitySet !== null &&
          stored.attributes.kind === 'file' &&
          key !== visual.selectedNodeId &&
          (stored.attributes.community === undefined ||
            !visual.activeCommunitySet.has(stored.attributes.community))
        ) {
          return { ...data, visibility: 'hidden' };
        }

        const dirColors = DIRECTIONAL_COLORS[visual.theme];
        const themed = {
          labelColor: visual.theme === 'dark' ? '#e9f1f2' : '#17181a',
          labelSize: 12,
          labelFont: '"Inter Variable", Inter, system-ui, sans-serif',
          labelPosition: 'below' as const,
          backdropColor: visual.theme === 'dark' ? '#061119' : '#ffffff',
          backdropBorderColor:
            visual.theme === 'dark' ? 'rgba(45, 212, 191, 0.55)' : 'rgba(15, 118, 110, 0.45)',
          backdropBorderWidth: 1,
          backdropCornerRadius: 6,
          backdropPadding: 6,
        };
        const baseColor = overlayNodeColor(stored, visual.overlay, visual.theme, visual.range);
        const scale = dense
          ? Math.max(0.25, Math.min(0.78, 18 / Math.sqrt(display.order))) * (compact ? 0.54 : 1)
          : 1;
        const baseSize = overlayNodeSize(stored, visual.overlay, visual.range) * scale;
        const pxPerUnit = sigmaRef.current?.scaleSize(1) ?? 0;

        const { trace } = visual.visualState;
        const hasTrace = trace.activeChain !== null;

        if (hasTrace) {
          const stepIndex = trace.stepByNode.get(key);
          if (stepIndex !== undefined) {
            const isSelected = key === visual.selectedNodeId;
            return {
              ...data,
              ...themed,
              color: isSelected ? baseColor : dirColors.tracePrimary,
              size: Math.max(
                baseSize + (isSelected ? 2 : 1.6),
                minNodeSizeForScale(
                  isSelected ? SELECTED_MIN_NODE_PX : TRACE_MIN_NODE_PX,
                  pxPerUnit,
                ),
              ),
              label: compact ? String(stepIndex) : `${stepIndex} · ${stored.attributes.label}`,
              labelVisibility: 'visible',
              backdropVisibility: 'visible',
              backdropBorderColor: isSelected ? baseColor : dirColors.tracePrimary,
            };
          }
          if (trace.altNodes.has(key)) {
            return {
              ...data,
              ...themed,
              color: dirColors.traceAlt,
              size: Math.max(baseSize + 1, minNodeSizeForScale(FOCUSED_MIN_NODE_PX, pxPerUnit)),
              labelVisibility: 'auto',
            };
          }
          return {
            ...data,
            ...themed,
            color: fadedColor(baseColor, visual.theme),
            size: Math.max(1, baseSize * 0.48),
            label: '',
          };
        }

        if (visual.visualState.active && !visual.visualState.litNodes.has(key)) {
          return {
            ...data,
            ...themed,
            color: fadedColor(baseColor, visual.theme),
            size: baseSize * 0.58,
            label: '',
          };
        }

        if (key === visual.selectedNodeId) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: Math.max(baseSize + 1.8, minNodeSizeForScale(SELECTED_MIN_NODE_PX, pxPerUnit)),
            labelVisibility: 'visible',
            backdropVisibility: 'visible',
            backdropBorderColor: baseColor,
          };
        }

        if (key === visual.hoveredNodeId) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: Math.max(baseSize + 1.4, minNodeSizeForScale(SELECTED_MIN_NODE_PX, pxPerUnit)),
            labelVisibility: 'visible',
            backdropVisibility: 'visible',
          };
        }

        if (
          visual.prominent &&
          !visual.prominent.has(key) &&
          (visual.visualState.incomingNodes.has(key) || visual.visualState.outgoingNodes.has(key))
        ) {
          return { ...data, ...themed, color: baseColor, size: baseSize * 0.76, label: '' };
        }

        if (visual.scope === 'near' && visual.visualState.litNodes.has(key)) {
          const primary = visual.visualState.incomingNodes.has(key) ? dirColors.in : dirColors.out;
          const sideCount = visual.visualState.incomingNodes.has(key)
            ? visual.visualState.incomingNodes.size
            : visual.visualState.outgoingNodes.size;
          const showName = sideCount <= (compact ? 4 : 10);
          return {
            ...data,
            ...themed,
            color: primary,
            size: showName ? 5 : compact ? 2.6 : Math.min(7, baseSize + 1.6),
            labelVisibility: showName ? 'visible' : 'auto',
            backdropVisibility: showName ? 'visible' : 'hidden',
            backdropBorderColor: fadedColor(primary, visual.theme),
          };
        }
        if (visual.visualState.incomingNodes.has(key)) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: Math.max(baseSize + 1, minNodeSizeForScale(FOCUSED_MIN_NODE_PX, pxPerUnit)),
            backdropBorderColor: dirColors.in,
          };
        }

        if (visual.visualState.outgoingNodes.has(key)) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: Math.max(baseSize + 1, minNodeSizeForScale(FOCUSED_MIN_NODE_PX, pxPerUnit)),
            backdropBorderColor: dirColors.out,
          };
        }

        if (visual.scope === 'impact' && visual.blastAnalysis !== null) {
          const hop = visual.blastAnalysis.depths.get(key);
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: dense
              ? baseSize
              : Math.max(baseSize + 0.8, minNodeSizeForScale(FOCUSED_MIN_NODE_PX, pxPerUnit)),
            label:
              hop !== undefined && hop >= 1
                ? `${stored.attributes.label} (${hop}h)`
                : stored.attributes.label,
          };
        }

        if (visual.visualState.active) {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: Math.max(baseSize + 1, minNodeSizeForScale(FOCUSED_MIN_NODE_PX, pxPerUnit)),
          };
        }
        const landmark = landmarks?.get(key);
        if (landmark && !compact && visual.overlay.colorBy === 'community') {
          return {
            ...data,
            ...themed,
            color: baseColor,
            size: baseSize + 1,
            label: landmark,
            labelVisibility: 'visible',
            backdropVisibility: 'visible',
            backdropBorderColor: fadedColor(baseColor, visual.theme),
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
        if (!isEdgeInScope(storedEdge, visual.visualState.scopeNodes)) {
          return { ...data, visibility: 'hidden' };
        }
        if (visual.activeCommunitySet !== null) {
          const sourceNode = byKey.get(storedEdge.source);
          const targetNode = byKey.get(storedEdge.target);
          const sourceHidden =
            sourceNode !== undefined &&
            sourceNode.attributes.kind === 'file' &&
            sourceNode.key !== visual.selectedNodeId &&
            (sourceNode.attributes.community === undefined ||
              !visual.activeCommunitySet.has(sourceNode.attributes.community));
          const targetHidden =
            targetNode !== undefined &&
            targetNode.attributes.kind === 'file' &&
            targetNode.key !== visual.selectedNodeId &&
            (targetNode.attributes.community === undefined ||
              !visual.activeCommunitySet.has(targetNode.attributes.community));
          if (sourceHidden || targetHidden) return { ...data, visibility: 'hidden' };
        }

        const type = storedEdge.attributes.type;
        const baseColor = edgeBaseColor(type, visual.theme);
        const baseSize = edgeBaseSize(type);
        const dirColors = DIRECTIONAL_COLORS[visual.theme];
        const { trace } = visual.visualState;

        if (trace.activeChain !== null) {
          if (trace.primaryEdges.has(key)) {
            return {
              ...data,
              color: dirColors.tracePrimary,
              size: 2.1,
            };
          }
          if (trace.altEdges.has(key)) {
            return {
              ...data,
              color: dirColors.traceAlt,
              size: 1.8,
            };
          }
          return {
            ...data,
            color: fadedColor(baseColor, visual.theme),
            visibility: dense ? 'hidden' : 'visible',
            size: 0.5,
          };
        }

        if (
          visual.prominent &&
          ((visual.visualState.incomingEdges.has(key) &&
            !visual.prominent.has(storedEdge.source)) ||
            (visual.visualState.outgoingEdges.has(key) && !visual.prominent.has(storedEdge.target)))
        ) {
          return {
            ...data,
            color: fadedColor(
              visual.visualState.incomingEdges.has(key) ? dirColors.in : dirColors.out,
              visual.theme,
            ),
            size: 0.6,
          };
        }
        if (
          visual.scope === 'near' &&
          !visual.visualState.incomingEdges.has(key) &&
          !visual.visualState.outgoingEdges.has(key)
        )
          return { ...data, visibility: 'hidden' };
        if (
          visual.scope === 'near' &&
          visual.visualState.incomingEdges.size > 20 &&
          visual.visualState.incomingEdges.has(key) &&
          visual.hoveredNodeId === null
        ) {
          return {
            ...data,
            size: 0.8,
            color: fadedColor(
              visual.visualState.incomingEdges.has(key) ? dirColors.in : dirColors.out,
              visual.theme,
            ),
          };
        }
        if (visual.visualState.outgoingEdges.has(key)) {
          return {
            ...data,
            color: dirColors.out,
            size: dense ? (visual.scope === 'impact' ? 0.75 : 1.4) : 1.65,
          };
        }
        if (visual.visualState.incomingEdges.has(key)) {
          return {
            ...data,
            color: dirColors.in,
            size: dense ? (visual.scope === 'impact' ? 0.75 : 1.4) : 1.65,
          };
        }
        if (visual.visualState.focusSliceEdges.has(key)) {
          return {
            ...data,
            color: visual.theme === 'dark' ? '#2dd4bf' : '#0f766e',
            size: 1.8,
          };
        }
        if (visual.scope === 'impact' && !visual.visualState.active) {
          if (visual.visualState.stepDownEdges.has(key)) {
            return {
              ...data,
              color: dirColors.stepDown,
              size: 1.4,
            };
          }
          return {
            ...data,
            color: fadedColor(baseColor, visual.theme),
            size: 0.9,
          };
        }
        if (visual.visualState.active) {
          return {
            ...data,
            color: fadedColor(baseColor, visual.theme),
            visibility: dense ? 'hidden' : 'visible',
            size: 0.5,
          };
        }
        if (dense)
          return { ...data, size: 0.6, color: visual.theme === 'dark' ? '#2b3949' : '#ced9e2' };
        return { ...data, color: baseColor, size: baseSize };
      },
    });
    sigmaRef.current = sigma;
    container.__gitgSigma = sigma;

    // Panel and sheet changes resize the viewport after the selection event.
    // Recenter only on resize, preserving deliberate manual panning and zoom.
    const resizeObserver = new ResizeObserver(() => {
      // A reduced-motion sheet can resize in a single frame. Update Sigma's
      // drawing buffer before fitting the new camera, even if its ratio is unchanged.
      sigma.resize().scheduleRender();
      const nextCompact = container.clientWidth < 600;
      if (nextCompact !== compact) {
        compact = nextCompact;
        sigma.refresh();
      }
      const visual = visualRef.current;
      if (visual.selectedNodeId === null || visual.scope !== 'all') return;
      if (dense) {
        const { incoming, outgoing } = neighborsOf(graph, visual.selectedNodeId);
        frameNodes([visual.selectedNodeId, ...incoming, ...outgoing], 0);
        return;
      }
      const point = framedPoint(sigma, visual.selectedNodeId);
      if (point) sigma.getCamera().setState({ x: point.x, y: point.y });
    });
    resizeObserver.observe(container);
    sigma.on('enterNode', ({ node }) => setHovered(node));
    sigma.on('leaveNode', () => setHovered(null));
    sigma.on('clickNode', ({ node }) => {
      const current = visualRef.current;
      // In blast-radius mode, clicking a downstream dependent traces its shortest
      // path first; clicking the already-traced target switches selection to it.
      if (
        current.scope === 'impact' &&
        node !== current.selectedNodeId &&
        current.blastAnalysis?.depths.has(node) &&
        current.tracedTargetId !== node
      ) {
        onTraceNodeRef.current?.(node);
        return;
      }
      selectNode(node);
      onSelectRef.current?.(node);
    });
    sigma.on('clickStage', () => {
      selectNode(null);
      clearFocus();
      onSelectRef.current?.(null);
    });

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
    let nodeCalls = 0;
    let iterations = 0;
    let pinnedDragged: string[] = [];

    const stopLayout = (): void => {
      clearTimeout(settleTimer);
      if (fallbackFrame !== undefined) {
        cancelAnimationFrame(fallbackFrame);
        fallbackFrame = undefined;
      }
      layout?.stop();
    };
    layoutStopRef.current = stopLayout;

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
      if (dense || reducedMotion() || display.order <= 1 || display.order > 10_000) return;
      if (layersAppliedRef.current) return;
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
          if (options?.refitIfPristine === true) {
            const camera = sigma.getCamera();
            if (isPristineCameraState(camera)) {
              void camera.reset({ duration: 0 }).catch(() => undefined);
            }
          }
        }, settleMs);
      } catch {
        options?.onSettle?.();
        if (!syncFallbackDone) {
          syncFallbackDone = true;
          let remaining = FALLBACK_LAYOUT_ITERATIONS;
          const step = (): void => {
            if (layersAppliedRef.current) return;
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
    if (dense) {
      frameNodes(
        graph.nodes
          .filter((n) => n.attributes.kind === 'file' || n.attributes.kind === 'package')
          .map((n) => n.key),
        0,
      );
    } else if (!reducedMotion() && display.order > 1) {
      startLayout(FA2_SETTLE_MS, { refitIfPristine: true });
    }

    sigma.on('nodeDragStart', ({ node, allDraggedNodes }) => {
      stopLayout();
      releasePinned();
      pinnedDragged = [node, ...allDraggedNodes];
      for (const dragged of pinnedDragged) {
        if (display.hasNode(dragged)) display.setNodeAttribute(dragged, 'fixed', true);
      }
    });
    sigma.on('nodeDragEnd', () => {
      if (dense || reducedMotion() || layersAppliedRef.current) {
        releasePinned();
        return;
      }
      startLayout(FA2_DRAG_SETTLE_MS, { onSettle: releasePinned });
    });

    return () => {
      stopLayout();
      resizeObserver.disconnect();
      layoutStopRef.current = null;
      savedMapCoordsRef.current = null;
      layersAppliedRef.current = false;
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
  }, [graph, byKey, edgeByKey, selectNode, setHovered, clearFocus, frameNodes]);

  // Apply or restore Map vs Layers node coordinates on the live display graph.
  useEffect(() => {
    const sigma = sigmaRef.current;
    if (sigma === null) return;
    const display = sigma.getGraph();

    if (layeredLayout !== null && layeredLayout.coordinates.size > 0) {
      layoutStopRef.current?.();
      if (savedMapCoordsRef.current === null) {
        const snapshot = new Map<string, RingCoordinate>();
        display.forEachNode((nodeKey, attrs) => {
          snapshot.set(nodeKey, { x: attrs.x, y: attrs.y });
        });
        savedMapCoordsRef.current = snapshot;
      }
      layersAppliedRef.current = true;
      for (const [nodeKey, coord] of layeredLayout.coordinates) {
        if (display.hasNode(nodeKey)) {
          display.setNodeAttribute(nodeKey, 'x', coord.x);
          display.setNodeAttribute(nodeKey, 'y', coord.y);
        }
      }
      sigma.refresh();
      const keys = [...layeredLayout.coordinates.keys()];
      frameNodes(keys, reducedMotion() ? 0 : 280);
      return;
    }

    if (layersAppliedRef.current && savedMapCoordsRef.current !== null) {
      for (const [nodeKey, coord] of savedMapCoordsRef.current) {
        if (display.hasNode(nodeKey)) {
          display.setNodeAttribute(nodeKey, 'x', coord.x);
          display.setNodeAttribute(nodeKey, 'y', coord.y);
        }
      }
      savedMapCoordsRef.current = null;
      layersAppliedRef.current = false;
      sigma.refresh();
    }
  }, [layeredLayout, frameNodes]);

  useEffect(() => {
    // Repaint through reducers whenever visual state, filters, trace or theme change.
    void visualState;
    void filter;
    void theme;
    void overlay;
    void activeCommunitySet;
    sigmaRef.current?.refresh();
  }, [visualState, filter, theme, overlay, activeCommunitySet]);

  // Auto-frame when entering Neighbors or Blast Radius scope, or pinning a trace.
  useEffect(() => {
    const sigma = sigmaRef.current;
    if (sigma === null) return;
    if (scope === 'near' || (scope === 'impact' && impactLayout === 'layers')) return;
    if (scope === 'impact' && tracedTargetId !== null && pinnedTrace.activeChain !== null) {
      frameNodes(pinnedTrace.activeChain, reducedMotion() ? 0 : 280);
      return;
    }
    if (scope === 'impact' && blastAnalysis !== null && blastAnalysis.depths.size > 0) {
      const keys = [...blastAnalysis.depths.keys()].filter((key) => isNodeShownRef.current(key));
      frameNodes(keys, reducedMotion() ? 0 : 280);
      return;
    }
  }, [scope, impactLayout, tracedTargetId, pinnedTrace.activeChain, blastAnalysis, frameNodes]);

  // Smoothly frame the selected node and its immediate neighborhood on selection change.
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
    if (scope !== 'all') return;
    const sigma = sigmaRef.current;
    if (sigma === null || !sigma.getGraph().hasNode(selectedNodeId)) return;
    const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
    frameNodes([selectedNodeId, ...incoming, ...outgoing], reducedMotion() ? 0 : 250);
  }, [selectedNodeId, scope, graph, frameNodes]);

  return (
    <div
      className="relative h-full w-full"
      data-graph-nodes={visibleCount}
      data-focused-nodes={focusedNodesAttr}
      data-selected-node={selectedNodeId ?? ''}
      data-graph-scope={scope}
      data-graph-layout={scope === 'impact' ? impactLayout : 'map'}
      role="img"
      aria-label={`Repository graph showing ${visibleCount} nodes`}
    >
      <div ref={containerRef} className="absolute inset-0" />
      {layeredLayout !== null && layeredLayout.columns.length > 0 && (
        <section
          aria-label="Blast radius hop layers"
          className="pointer-events-none absolute top-3 left-1/2 z-[6] flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--wb-line-strong)] bg-[var(--wb-panel)]/90 px-3 py-1 text-sm shadow-sm backdrop-blur-xs"
        >
          {layeredLayout.columns.map((column, idx) => (
            <span key={column.hop} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              {idx > 0 && (
                <span aria-hidden="true" className="text-[var(--wb-muted)]">
                  →
                </span>
              )}
              <span
                className={
                  column.hop === 0
                    ? 'font-semibold text-[var(--wb-accent)]'
                    : 'font-medium text-[var(--wb-edge-in)]'
                }
              >
                {column.label}
              </span>
              <span className="text-[var(--wb-muted)] tabular-nums">({column.count})</span>
            </span>
          ))}
        </section>
      )}
    </div>
  );
});
