import '@/styles/workspace.css';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  ArrowLeft,
  ArrowRight,
  ChartNoAxesColumn,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  FolderTree,
  GitBranch,
  History,
  Minus,
  Network,
  PanelRight,
  PanelRightClose,
  Plus,
  RotateCcw,
  Route,
  Sparkles,
  X,
} from 'lucide-react';
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import type { AnalysisView } from '@/api/contracts';
import { useShellMode } from '@/app/shell-mode';
import { ThemeToggle, Wordmark } from '@/app/site-header';
import {
  nodeKey,
  type RepositoryAddress,
  repositoryLocation,
  type WorkspaceSearch,
  workspaceLocation,
} from '@/app/workspace-search';
import { shortSha } from '@/modules/analysis';
import type { GraphFocusRequest } from '@/modules/answer';
import { getAnalysisGraph } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import {
  buildFileTree,
  communityColor,
  computeBlastRadius,
  computeGraphInsights,
  DIRECTIONAL_COLORS,
  filterFromSearchParams,
  formatNodeKindLabel,
  type GraphFilter,
  type GraphOverlay,
  type GraphScope,
  type ImpactLayoutMode,
  isEdgeVisible,
  isNodeVisible,
  neighborsOf,
  nodesByKey,
  overlayFromSearchParams,
  parseGraphBody,
  resolveFocusGraph,
  resolveSheetDragDetent,
  resolveSheetFlickDetent,
  type SheetDetent,
  serializeFileClassesParam,
  serializeNodeKindsParam,
  traceShortestPaths,
  useGraphUiStore,
} from '@/modules/graph';
import { type GraphCameraHandle, SigmaGraph } from '@/modules/graph/sigma-graph';
import { useThemeStore } from '@/modules/theme';
import { AskRail } from './ask-rail';
import { FileTree } from './file-tree';
import { GraphToolbar } from './graph-toolbar';
import { NodeInspector } from './node-inspector';
import { SummaryPanel, SummarySky } from './summary-view';

export type WorkspaceView = 'graph' | 'summary';
export type { SheetDetent };

type RailTab = 'details' | 'files' | 'ask' | 'history';

const WIDE_WORKSPACE = '(min-width: 1024px), (min-width: 720px) and (max-height: 520px)';
const DOCKED_TREE_QUERY = '(min-width: 1200px)';

const HUD_BUTTON_CLASS =
  'inline-flex min-h-11 min-w-9 justify-center sm:min-h-8 items-center gap-1 rounded-[7px] px-2 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45';

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

/** True for a text field, select or contenteditable host, where shortcuts belong to the field. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function useMediaQuery(queryString: string): boolean {
  const [matches, setMatches] = useState(
    () => globalThis.matchMedia?.(queryString).matches === true,
  );
  useEffect(() => {
    const query = globalThis.matchMedia?.(queryString);
    if (query === undefined) return;
    const onChange = (event: MediaQueryListEvent): void => setMatches(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [queryString]);
  return matches;
}

function ViewLink({
  view,
  activeView,
  analysisId,
  address,
  label,
  icon,
}: {
  readonly view: WorkspaceView;
  readonly activeView: WorkspaceView;
  readonly analysisId: string;
  readonly address: RepositoryAddress | undefined;
  readonly label: string;
  readonly icon: ReactNode;
}): ReactNode {
  const active = activeView === view;
  const search = useSearch({ strict: false });
  return (
    <Link
      {...workspaceLocation(analysisId, address, view, search)}
      aria-current={active ? 'page' : undefined}
      className={
        active
          ? 'inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 rounded-[7px] bg-[var(--wb-accent)] px-3 text-sm font-medium text-[var(--wb-accent-ink)] transition-[transform] duration-[140ms] ease-[var(--ease)] active:scale-[0.97] motion-reduce:active:scale-100'
          : 'inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 rounded-[7px] px-3 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100'
      }
    >
      {icon}
      <span>{label}</span>
    </Link>
  );
}

export function GraphWorkspace({
  view,
  activeView,
  address,
}: {
  readonly address?: RepositoryAddress | undefined;
  readonly view: AnalysisView;
  readonly activeView: WorkspaceView;
}): ReactNode {
  useShellMode('workbench');
  const desktop = useMediaQuery(WIDE_WORKSPACE);
  const dockedTree = useMediaQuery(DOCKED_TREE_QUERY);
  const theme = useThemeStore((state) => state.theme);
  const epoch = useCredentialStore((state) => state.epoch);

  const selectedNodeId = useGraphUiStore((state) => state.selectedNodeId);
  const hoveredNodeId = useGraphUiStore((state) => state.hoveredNodeId);
  const focusLabel = useGraphUiStore((state) => state.focusLabel);
  const focusedIds = useGraphUiStore((state) => state.focusedIds);
  const scope = useGraphUiStore((state) => state.scope);
  const impactLayout = useGraphUiStore((state) => state.impactLayout);
  const tracedTargetId = useGraphUiStore((state) => state.tracedTargetId);
  const activePathIndex = useGraphUiStore((state) => state.activePathIndex);
  const activeCommunities = useGraphUiStore((state) => state.activeCommunities);
  const historyIds = useGraphUiStore((state) => state.historyIds);

  const selectNode = useGraphUiStore((state) => state.selectNode);
  const setHovered = useGraphUiStore((state) => state.setHovered);
  const clearFocus = useGraphUiStore((state) => state.clearFocus);
  const setFocus = useGraphUiStore((state) => state.setFocus);
  const setScope = useGraphUiStore((state) => state.setScope);
  const setImpactLayout = useGraphUiStore((state) => state.setImpactLayout);
  const setTraceTarget = useGraphUiStore((state) => state.setTraceTarget);
  const setActivePathIndex = useGraphUiStore((state) => state.setActivePathIndex);
  const setActiveCommunities = useGraphUiStore((state) => state.setActiveCommunities);
  const toggleCommunity = useGraphUiStore((state) => state.toggleCommunity);
  const clearHistory = useGraphUiStore((state) => state.clearHistory);
  const resetGraph = useGraphUiStore((state) => state.reset);

  const [sheetDetent, setSheetDetent] = useState<SheetDetent>('peek');
  const [sheetStatus, setSheetStatus] = useState('');
  const [railTab, setRailTab] = useState<RailTab>('ask');
  const [treeOpen, setTreeOpen] = useState(false);
  const sidePanel = usePanelRef();
  const startCollapsed = (view.counts?.files ?? 0) > 100;
  const [collapsed, setCollapsed] = useState(startCollapsed);
  const showPanel = useCallback(() => {
    const panel = sidePanel.current;
    if (panel?.isCollapsed()) panel.resize(368);
  }, [sidePanel]);
  const [revealTick, setRevealTick] = useState(0);

  const mobileRailRef = useRef<HTMLElement | null>(null);
  const desktopDetailsRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    readonly active: boolean;
    readonly pointerId: number | null;
    readonly startY: number;
    readonly startTime: number;
  }>({
    active: false,
    pointerId: null,
    startY: 0,
    startTime: 0,
  });

  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const {
    kinds,
    classes,
    colorBy,
    sizeBy,
    node,
    scope: urlScopeParam,
    trace,
    layout: urlLayoutParam,
  } = search;
  const urlNodeParam = address ? nodeKey(node) : node;
  const urlTraceParam = address ? nodeKey(trace) : trace;
  const cameraRef = useRef<GraphCameraHandle | null>(null);
  const lastUrlKeyRef = useRef<string | null>(null);
  const filter = useMemo(() => filterFromSearchParams({ kinds, classes }), [kinds, classes]);
  const overlay = useMemo(() => overlayFromSearchParams({ colorBy, sizeBy }), [colorBy, sizeBy]);

  const changeDetent = useCallback((next: SheetDetent, announce = false): void => {
    setSheetDetent(next);
    if (announce) setSheetStatus(next === 'expanded' ? 'Panel expanded.' : 'Panel collapsed.');
  }, []);

  const updateSearch = useCallback(
    (
      patch: Partial<{
        view: WorkspaceView;
        node: string;
        kinds: string;
        classes: string;
        colorBy: 'community' | 'complexity';
        sizeBy: 'imports' | 'complexity';
        scope: GraphScope;
        trace: string;
        layout: ImpactLayoutMode;
      }>,
      options?: { readonly replace?: boolean },
    ): void => {
      const targetView = patch.view ?? activeView;
      const merge = (prev: WorkspaceSearch): WorkspaceSearch =>
        workspaceLocation(view.id, address, targetView, {
          ...prev,
          // A line belongs to the file it was linked with.
          ...('node' in patch ? { line: undefined } : {}),
          ...patch,
        }).search;
      if (!address) {
        void navigate({
          to: '/analyses/$analysisId',
          params: { analysisId: view.id },
          search: merge,
          replace: options?.replace ?? true,
        });
        return;
      }
      void navigate({
        ...repositoryLocation(address, targetView),
        search: merge,
        replace: options?.replace ?? true,
      });
    },
    [navigate, view.id, address, activeView],
  );

  const onFilterChange = useCallback(
    (next: GraphFilter): void => {
      updateSearch({
        kinds: serializeNodeKindsParam(next.nodeKinds),
        classes: serializeFileClassesParam(next.fileClasses),
      });
    },
    [updateSearch],
  );

  const onOverlayChange = useCallback(
    (next: GraphOverlay): void => {
      updateSearch({
        colorBy: next.colorBy === 'community' ? undefined : next.colorBy,
        sizeBy: next.sizeBy === 'imports' ? undefined : next.sizeBy,
      });
    },
    [updateSearch],
  );

  const onResetFilters = useCallback((): void => {
    setActiveCommunities(null);
    updateSearch({
      kinds: undefined,
      classes: undefined,
      colorBy: undefined,
      sizeBy: undefined,
    });
  }, [setActiveCommunities, updateSearch]);

  const onReset = useCallback((): void => {
    resetGraph();
    setRailTab('ask');
    setSheetDetent('peek');
    updateSearch({
      node: undefined,
      kinds: undefined,
      classes: undefined,
      colorBy: undefined,
      sizeBy: undefined,
      scope: undefined,
      trace: undefined,
      layout: undefined,
    });
    cameraRef.current?.fitView();
  }, [resetGraph, updateSearch]);

  useEffect(() => {
    void view.id;
    resetGraph();
    setRailTab('ask');
    setSheetDetent('peek');
    lastUrlKeyRef.current = null;
    return () => resetGraph();
  }, [resetGraph, view.id]);

  // Fetch the graph for completed analyses so both Summary hotspots and Graph
  // share the same cached snapshot.
  const graphQuery = useQuery({
    queryKey: ['analysis-graph', view.id, epoch],
    queryFn: ({ signal }) => getAnalysisGraph(view.id, { token: currentToken(), signal }),
    retry: false,
    staleTime: 60_000,
    enabled: true,
  });

  const graph = useMemo(
    () => (graphQuery.data === undefined ? null : parseGraphBody(graphQuery.data)),
    [graphQuery.data],
  );
  const byKey = useMemo(() => (graph === null ? new Map() : nodesByKey(graph.nodes)), [graph]);
  const fileTree = useMemo(
    () => (graph === null ? null : buildFileTree(graph, view.repository.repo)),
    [graph, view.repository.repo],
  );
  const insights = useMemo(() => (graph === null ? null : computeGraphInsights(graph)), [graph]);
  const allCommunityIds = useMemo(
    () => (insights === null ? [] : insights.areas.map((area) => area.community)),
    [insights],
  );
  const activeCommunitySet = useMemo(
    () => (activeCommunities === null ? null : new Set(activeCommunities)),
    [activeCommunities],
  );

  const selectedNode = selectedNodeId === null ? undefined : byKey.get(selectedNodeId);
  const selectedNeighbors = useMemo(() => {
    if (graph === null || selectedNodeId === null) {
      return { incoming: EMPTY_STRING_SET, outgoing: EMPTY_STRING_SET };
    }
    return neighborsOf(graph, selectedNodeId);
  }, [graph, selectedNodeId]);

  const blastAnalysis = useMemo(
    () =>
      graph !== null && selectedNodeId !== null ? computeBlastRadius(graph, selectedNodeId) : null,
    [graph, selectedNodeId],
  );

  const validTracedTargetId =
    scope === 'impact' &&
    tracedTargetId !== null &&
    blastAnalysis !== null &&
    tracedTargetId !== selectedNodeId &&
    blastAnalysis.depths.has(tracedTargetId)
      ? tracedTargetId
      : null;

  const tracedChains = useMemo(() => {
    if (graph === null || blastAnalysis === null || validTracedTargetId === null) return [];
    return traceShortestPaths(graph, blastAnalysis, validTracedTargetId, 6);
  }, [graph, blastAnalysis, validTracedTargetId]);

  const activeChain =
    tracedChains.length > 0
      ? (tracedChains[Math.min(activePathIndex, tracedChains.length - 1)] ?? null)
      : null;

  const affectedCount =
    blastAnalysis !== null
      ? Math.max(0, blastAnalysis.depths.size - blastAnalysis.seedIds.size)
      : 0;

  const { visibleCount, visibleEdgeCount } = useMemo(() => {
    if (graph === null) return { visibleCount: 0, visibleEdgeCount: 0 };
    let scopeSet: ReadonlySet<string> | null = null;
    if (scope === 'near' && selectedNodeId !== null) {
      scopeSet = new Set([
        selectedNodeId,
        ...selectedNeighbors.incoming,
        ...selectedNeighbors.outgoing,
      ]);
    } else if (scope === 'impact' && blastAnalysis !== null && blastAnalysis.depths.size > 0) {
      scopeSet = new Set(blastAnalysis.depths.keys());
    }

    const shownIds = new Set<string>();
    for (const node of graph.nodes) {
      if (!isNodeVisible(node, filter)) continue;
      if (scopeSet !== null && !scopeSet.has(node.key)) continue;
      if (
        activeCommunitySet !== null &&
        node.attributes.kind === 'file' &&
        node.key !== selectedNodeId &&
        (node.attributes.community === undefined ||
          !activeCommunitySet.has(node.attributes.community))
      ) {
        continue;
      }
      shownIds.add(node.key);
    }

    let edges = 0;
    for (const edge of graph.edges) {
      if (!isEdgeVisible(edge, filter, byKey)) continue;
      if (shownIds.has(edge.source) && shownIds.has(edge.target)) edges += 1;
    }

    return { visibleCount: shownIds.size, visibleEdgeCount: edges };
  }, [
    graph,
    filter,
    scope,
    selectedNodeId,
    selectedNeighbors,
    blastAnalysis,
    activeCommunitySet,
    byKey,
  ]);

  const selectedVisible = selectedNode !== undefined && isNodeVisible(selectedNode, filter);
  const effectiveRailTab: RailTab =
    desktop && railTab === 'files' ? (selectedNode !== undefined ? 'details' : 'ask') : railTab;
  const detailsOpen = effectiveRailTab === 'details' && selectedNode !== undefined;

  const detailsNodeId = detailsOpen ? selectedNodeId : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset scroll when the displayed node changes.
  useEffect(() => {
    if (mobileRailRef.current !== null) mobileRailRef.current.scrollTop = 0;
    if (desktopDetailsRef.current !== null) desktopDetailsRef.current.scrollTop = 0;
  }, [detailsNodeId]);

  // Single URL -> Store hydration effect (shared links, reloads, Back/Forward).
  useEffect(() => {
    if (activeView !== 'graph' || graph === null) return;
    const urlStateKey = `${view.id}|${urlNodeParam ?? ''}|${urlScopeParam ?? ''}|${urlTraceParam ?? ''}|${urlLayoutParam ?? ''}`;
    if (lastUrlKeyRef.current === urlStateKey) return;
    lastUrlKeyRef.current = urlStateKey;

    const current = useGraphUiStore.getState();
    const validNode = urlNodeParam !== undefined && byKey.has(urlNodeParam) ? urlNodeParam : null;
    if (validNode === null) {
      if (current.selectedNodeId !== null) selectNode(null);
      if (current.scope !== 'all') setScope('all');
      if (current.tracedTargetId !== null) setTraceTarget(null);
      if (current.impactLayout !== 'map') setImpactLayout('map');
      if (
        urlNodeParam !== undefined ||
        urlScopeParam !== undefined ||
        urlTraceParam !== undefined ||
        urlLayoutParam !== undefined
      ) {
        updateSearch({
          node: undefined,
          scope: undefined,
          trace: undefined,
          layout: undefined,
        });
      }
      return;
    }

    if (current.selectedNodeId !== validNode) {
      selectNode(validNode);
      if (desktop) showPanel();
      setRailTab('details');
      if (!desktop) setSheetDetent('expanded');
    }

    const nextTrace =
      urlTraceParam !== undefined && byKey.has(urlTraceParam) ? urlTraceParam : null;
    const nextScope: GraphScope = nextTrace !== null ? 'impact' : (urlScopeParam ?? 'all');
    const nextLayout: ImpactLayoutMode =
      nextScope === 'impact' && urlLayoutParam === 'layers' ? 'layers' : 'map';

    const afterSelect = useGraphUiStore.getState();
    if (afterSelect.scope !== nextScope) setScope(nextScope);
    if (afterSelect.impactLayout !== nextLayout) setImpactLayout(nextLayout);
    if (afterSelect.tracedTargetId !== nextTrace) setTraceTarget(nextTrace);
  }, [
    activeView,
    graph,
    view.id,
    urlNodeParam,
    urlScopeParam,
    urlTraceParam,
    urlLayoutParam,
    byKey,
    desktop,
    showPanel,
    selectNode,
    setScope,
    setImpactLayout,
    setTraceTarget,
    updateSearch,
  ]);

  // Keyboard shortcuts: `/` search, `[` toggle file tree, `Escape` step back.
  useEffect(() => {
    if (activeView !== 'graph') return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      const editable = isEditableTarget(event.target);

      if (event.key === 'Escape') {
        if (editable && (event.target as HTMLElement).id !== 'graph-search') return;
        if (validTracedTargetId !== null) {
          setTraceTarget(null);
          updateSearch({ trace: undefined });
          return;
        }
        if (scope !== 'all') {
          setScope('all');
          updateSearch({ scope: undefined, trace: undefined, layout: undefined });
          return;
        }
        selectNode(null);
        clearFocus();
        setSheetDetent('peek');
        updateSearch({ node: undefined, scope: undefined, trace: undefined, layout: undefined });
        return;
      }

      if (editable) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === '/') {
        event.preventDefault();
        document.getElementById('graph-search')?.focus();
      } else if (event.key === '[' && desktop) {
        event.preventDefault();
        setTreeOpen((open) => !open);
      }
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [
    activeView,
    desktop,
    scope,
    validTracedTargetId,
    selectNode,
    clearFocus,
    setScope,
    setTraceTarget,
    updateSearch,
  ]);

  const handleSelectNode = useCallback(
    (
      nodeId: string,
      options?: {
        readonly nextScope?: GraphScope;
        readonly fly?: boolean;
        readonly mobileDetent?: SheetDetent;
      },
    ): void => {
      if (desktop) showPanel();
      else setSheetDetent(options?.mobileDetent ?? 'expanded');
      const nextScope = options?.nextScope ?? 'all';
      selectNode(nodeId);
      setScope(nextScope);
      setTraceTarget(null);
      setImpactLayout('map');
      setRailTab('details');
      // If the chosen node belongs to a hidden community, restore all communities.
      const node = byKey.get(nodeId);
      if (
        activeCommunitySet !== null &&
        node?.attributes.community !== undefined &&
        !activeCommunitySet.has(node.attributes.community)
      ) {
        setActiveCommunities(null);
      }
      updateSearch({
        node: nodeId,
        scope: nextScope === 'all' ? undefined : nextScope,
        trace: undefined,
        layout: undefined,
      });
      if (options?.fly) cameraRef.current?.flyToNode(nodeId);
    },
    [
      desktop,
      selectNode,
      showPanel,
      setScope,
      setTraceTarget,
      setImpactLayout,
      byKey,
      activeCommunitySet,
      setActiveCommunities,
      updateSearch,
    ],
  );

  const onSearchJump = useCallback(
    (nodeId: string): void => {
      handleSelectNode(nodeId, { fly: true });
    },
    [handleSelectNode],
  );

  const onToggleScope = useCallback(
    (mode: 'near' | 'impact'): void => {
      if (selectedNodeId === null) return;
      const next: GraphScope = scope === mode ? 'all' : mode;
      setActiveCommunities(null);
      clearFocus();
      setScope(next);
      setRailTab('details');
      updateSearch({
        scope: next === 'all' ? undefined : next,
        trace: undefined,
        layout: next === 'impact' && impactLayout === 'layers' ? 'layers' : undefined,
      });
    },
    [selectedNodeId, scope, impactLayout, setActiveCommunities, setScope, updateSearch, clearFocus],
  );

  const onExitScope = useCallback((): void => {
    setScope('all');
    setTraceTarget(null);
    setImpactLayout('map');
    updateSearch({ scope: undefined, trace: undefined, layout: undefined });
  }, [setScope, setTraceTarget, setImpactLayout, updateSearch]);

  const onImpactLayoutChange = useCallback(
    (nextLayout: ImpactLayoutMode): void => {
      setImpactLayout(nextLayout);
      updateSearch({ layout: nextLayout === 'map' ? undefined : nextLayout });
    },
    [setImpactLayout, updateSearch],
  );

  const onTraceTarget = useCallback(
    (targetId: string | null): void => {
      if (targetId === null) {
        setTraceTarget(null);
        updateSearch({ trace: undefined });
        return;
      }
      if (
        blastAnalysis === null ||
        !blastAnalysis.depths.has(targetId) ||
        targetId === selectedNodeId
      ) {
        return;
      }
      setActiveCommunities(null);
      setScope('impact');
      setTraceTarget(targetId);
      setRailTab('details');
      updateSearch({ scope: 'impact', trace: targetId });
    },
    [blastAnalysis, selectedNodeId, setActiveCommunities, setScope, setTraceTarget, updateSearch],
  );

  const onFocusSelection = useCallback((): void => {
    if (graph === null || selectedNodeId === null || !selectedVisible) return;
    const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
    cameraRef.current?.focusNodes([selectedNodeId, ...incoming, ...outgoing]);
  }, [graph, selectedNodeId, selectedVisible]);

  const onFocusGraph = useCallback(
    (request: GraphFocusRequest): void => {
      if (graph === null) return;
      const diagnosticPaths = new Set(
        (view.diagnostics ?? []).map((diagnostic) => diagnostic.path ?? '').filter(Boolean),
      );
      const result = resolveFocusGraph(graph, request.direction, { diagnosticPaths });
      if (result.ids.length === 0) {
        clearFocus();
        return;
      }
      setScope('all');
      setFocus(result.ids, result.label);
      updateSearch({ scope: undefined, trace: undefined, layout: undefined });
      cameraRef.current?.focusNodes(result.ids);
    },
    [graph, setScope, setFocus, clearFocus, updateSearch, view.diagnostics],
  );

  const onRevealInTree = useCallback((): void => {
    if (desktop) {
      setTreeOpen(true);
    } else {
      setRailTab('files');
      changeDetent('expanded', false);
    }
    setRevealTick((tick) => tick + 1);
  }, [desktop, changeDetent]);

  // Summary hotspot -> Graph navigation handlers.
  const openNodeFromSummary = useCallback(
    (nodeId: string, options?: { readonly scope?: 'all' | 'impact' }): void => {
      const nextScope = options?.scope ?? 'all';
      setActiveCommunities(null);
      selectNode(nodeId);
      setScope(nextScope);
      setTraceTarget(null);
      setImpactLayout('map');
      setRailTab('details');
      if (desktop) showPanel();
      else setSheetDetent('expanded');
      updateSearch(
        {
          view: 'graph',
          node: nodeId,
          scope: nextScope === 'all' ? undefined : nextScope,
          trace: undefined,
          layout: undefined,
        },
        { replace: false },
      );
    },
    [
      desktop,
      showPanel,
      selectNode,
      setScope,
      setTraceTarget,
      setImpactLayout,
      setActiveCommunities,
      updateSearch,
    ],
  );

  // The Blast radius answer's action (ADR 0011): open the workspace's blast
  // radius view for the node the answer already resolved. Matching by id (not
  // a case-folded path) keeps `README.md` and `readme.md` apart. The URL
  // carries node and scope=impact, so the view is shareable and Back returns to Ask.
  const onOpenBlastView = useCallback(
    (nodeId: string): void => {
      if (graph?.nodes.some((candidate) => candidate.key === nodeId) !== true) return;
      openNodeFromSummary(nodeId, { scope: 'impact' });
    },
    [graph, openNodeFromSummary],
  );

  const openCommunityFromSummary = useCallback(
    (community: number, hubNodeId: string): void => {
      setActiveCommunities([community]);
      if (hubNodeId.length > 0) selectNode(hubNodeId);
      setScope('all');
      setTraceTarget(null);
      setImpactLayout('map');
      setRailTab('details');
      if (desktop) showPanel();
      else setSheetDetent('expanded');
      updateSearch(
        {
          view: 'graph',
          node: hubNodeId.length > 0 ? hubNodeId : undefined,
          scope: undefined,
          trace: undefined,
          layout: undefined,
        },
        { replace: false },
      );
    },
    [
      desktop,
      showPanel,
      setActiveCommunities,
      selectNode,
      setScope,
      setTraceTarget,
      setImpactLayout,
      updateSearch,
    ],
  );

  const openChainFromSummary = useCallback(
    (originId: string, targetId: string): void => {
      if (originId.length === 0 || targetId.length === 0) return;
      setActiveCommunities(null);
      selectNode(originId);
      setScope('impact');
      setImpactLayout('layers');
      setTraceTarget(targetId);
      setRailTab('details');
      if (desktop) showPanel();
      else setSheetDetent('expanded');
      updateSearch(
        {
          view: 'graph',
          node: originId,
          scope: 'impact',
          trace: targetId,
          layout: 'layers',
        },
        { replace: false },
      );
    },
    [
      desktop,
      showPanel,
      setActiveCommunities,
      selectNode,
      setScope,
      setImpactLayout,
      setTraceTarget,
      updateSearch,
    ],
  );

  // Mobile sheet drag handlers.
  const resetDrag = (target: HTMLDivElement, pointerId: number | null): void => {
    if (pointerId !== null && target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture?.(pointerId);
    }
    dragStateRef.current = { active: false, pointerId: null, startY: 0, startTime: 0 };
  };

  const onSheetPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement | null)?.closest('button') !== null) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragStateRef.current = {
      active: true,
      pointerId: event.pointerId,
      startY: event.clientY,
      startTime: event.timeStamp,
    };
  };

  const onSheetPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragStateRef.current.active || event.pointerId !== dragStateRef.current.pointerId) return;
    const next = resolveSheetDragDetent(event.clientY - dragStateRef.current.startY);
    if (next !== null) {
      resetDrag(event.currentTarget, event.pointerId);
      changeDetent(next, true);
    }
  };

  const onSheetPointerEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragStateRef.current.active || event.pointerId !== dragStateRef.current.pointerId) return;
    const delta = event.clientY - dragStateRef.current.startY;
    const duration = event.timeStamp - dragStateRef.current.startTime;
    resetDrag(event.currentTarget, event.pointerId);
    if (event.type === 'pointerup') {
      const flick = resolveSheetFlickDetent(delta, duration);
      if (flick !== null) changeDetent(flick, true);
    }
  };

  const closeInspector = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    selectNode(null);
    clearFocus();
    setScope('all');
    setRailTab('ask');
    updateSearch({ node: undefined, scope: undefined, trace: undefined, layout: undefined });
    if (desktop) sidePanel.current?.collapse();
    else changeDetent('peek');
    if (event.detail === 0) document.getElementById('graph-search')?.focus();
  };

  const revealSelection = (): void => {
    if (selectedNode === undefined || selectedNode.attributes.kind === 'repo') return;
    const { kind, fileClass } = selectedNode.attributes;
    const fileClasses =
      kind === 'file' && filter.fileClasses.size > 0
        ? fileClass === undefined
          ? new Set<string>()
          : new Set([...filter.fileClasses, fileClass])
        : filter.fileClasses;
    onFilterChange({ ...filter, nodeKinds: new Set([...filter.nodeKinds, kind]), fileClasses });
  };

  // Hover card info on desktop stage.
  const hoveredNode = hoveredNodeId !== null ? byKey.get(hoveredNodeId) : undefined;
  const hoverRelation = useMemo((): string => {
    if (
      hoveredNode === undefined ||
      selectedNode === undefined ||
      hoveredNode.key === selectedNode.key
    ) {
      return '';
    }
    const hoverHop = blastAnalysis?.depths.get(hoveredNode.key);
    if (scope === 'impact' && hoverHop !== undefined && hoverHop >= 1) {
      return hoverHop === 1
        ? 'Direct dependent · Click to trace'
        : `${hoverHop} hops downstream · Click to trace`;
    }
    if (selectedNeighbors.incoming.has(hoveredNode.key)) {
      return `Imports ${selectedNode.attributes.label}`;
    }
    if (selectedNeighbors.outgoing.has(hoveredNode.key)) {
      return `Imported by ${selectedNode.attributes.label}`;
    }
    if (hoverHop !== undefined && hoverHop >= 2) {
      return `${hoverHop} hops downstream`;
    }
    return '';
  }, [hoveredNode, selectedNode, blastAnalysis, scope, selectedNeighbors]);

  const historyNodes = useMemo(
    () =>
      historyIds
        .map((id) => byKey.get(id))
        .filter((node): node is NonNullable<typeof node> => node !== undefined),
    [historyIds, byKey],
  );

  const dirColors = DIRECTIONAL_COLORS[theme];
  const selectedLabel = selectedNode?.attributes.label;
  const liveSummary = [
    selectedLabel !== undefined ? `Selected ${selectedLabel}.` : '',
    focusLabel !== null ? `Focused ${focusedIds.length} nodes: ${focusLabel}.` : '',
    sheetStatus,
  ]
    .filter(Boolean)
    .join(' ');

  const fileTreeElement =
    fileTree !== null ? (
      <FileTree
        tree={fileTree}
        selectedNodeId={selectedNodeId}
        selectedPath={selectedNode?.attributes.path}
        directIncoming={selectedNeighbors.incoming}
        directOutgoing={selectedNeighbors.outgoing}
        scope={scope}
        blastAnalysis={blastAnalysis}
        tracedTargetId={validTracedTargetId}
        activeCommunities={activeCommunitySet}
        revealTick={revealTick}
        onSelectFile={(nodeId) => {
          handleSelectNode(nodeId, { fly: true });
        }}
        onTraceFile={(nodeId) => {
          onTraceTarget(nodeId);
          if (!desktop) changeDetent('peek', false);
        }}
        onHoverFile={setHovered}
      />
    ) : null;

  const areas = insights?.areas ?? [];

  const graphPane = (
    <section
      aria-label="Repository graph"
      className="wb-stage relative flex h-full w-full flex-col overflow-hidden bg-[var(--wb-canvas)]"
    >
      <div className="relative min-h-0 flex-1">
        {graphQuery.isPending && (
          <div className="flex h-full w-full items-center justify-center p-6">
            <p className="text-sm text-[var(--wb-muted)]">Loading graph…</p>
          </div>
        )}
        {graphQuery.isError && graphQuery.data === undefined && (
          <div className="p-6">
            <p className="text-sm text-[var(--danger)]">The graph could not be loaded.</p>
            <button
              type="button"
              onClick={() => void graphQuery.refetch()}
              className="mt-3 inline-flex min-h-11 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-4 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
            >
              Try again
            </button>
          </div>
        )}
        {graph !== null && visibleCount > 0 && (
          <SigmaGraph
            graph={graph}
            filter={filter}
            overlay={overlay}
            blastAnalysis={blastAnalysis}
            tracedChains={tracedChains}
            onSelect={(nodeId) => {
              if (nodeId !== null) {
                setRailTab('details');
                showPanel();
                if (!desktop) setSheetDetent('expanded');
                updateSearch({ node: nodeId, trace: undefined });
                return;
              }
              updateSearch({
                node: undefined,
                scope: undefined,
                trace: undefined,
                layout: undefined,
              });
              if (desktop && startCollapsed && detailsOpen) {
                sidePanel.current?.collapse();
                setRailTab('ask');
              }
              if (!desktop) changeDetent('peek', false);
            }}
            onTraceNode={(nodeId) => onTraceTarget(nodeId)}
            ref={cameraRef}
          />
        )}
        {graph !== null && visibleCount === 0 && (
          <p
            role="status"
            className="grid h-full place-items-center px-5 pb-12 text-center text-sm text-[var(--wb-muted)]"
          >
            No nodes in this view. Change the filters or reset the view.
          </p>
        )}

        {/* A compact trace stays available while the inspector is out of view. */}
        {(desktop ? collapsed || !detailsOpen : sheetDetent === 'peek' || !detailsOpen) &&
          scope === 'impact' &&
          activeChain !== null &&
          validTracedTargetId !== null && (
            <section
              aria-label="Active dependency trace"
              className="absolute inset-x-3 top-3 z-10 flex flex-wrap items-center justify-between gap-2 rounded-[11px] border border-[var(--wb-edge-trace-line)] bg-[var(--wb-panel)]/95 px-2.5 py-1.5 shadow-[var(--shadow)] backdrop-blur-xs sm:inset-x-4 sm:flex-nowrap"
            >
              <div className="wb-scroll-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {activeChain.map((stepId, index) => {
                  const stepNode = byKey.get(stepId);
                  if (stepNode === undefined) return null;
                  const isOrigin = index === 0;
                  const isTarget = index === activeChain.length - 1;
                  return (
                    <div key={stepId} className="inline-flex shrink-0 items-center gap-1">
                      {index > 0 && (
                        <ArrowLeft
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-[var(--wb-edge-trace)]"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => cameraRef.current?.flyToNode(stepId)}
                        title={`${stepNode.attributes.path || stepNode.attributes.label} · Click to center`}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-2 text-sm whitespace-nowrap transition-[background-color] ${
                          isTarget
                            ? 'border-[var(--wb-edge-trace-line)] bg-[var(--wb-edge-trace-soft)] text-[var(--wb-ink)]'
                            : isOrigin
                              ? 'border-[var(--wb-accent)]/55 bg-[var(--wb-accent-soft)] text-[var(--wb-ink)]'
                              : 'border-[var(--wb-line)] bg-[var(--wb-surface)] text-[var(--wb-ink)] hover:bg-[var(--wb-panel-alt)]'
                        }`}
                      >
                        <span className="font-semibold text-[var(--wb-edge-trace)] tabular-nums">
                          {index}
                        </span>
                        <span
                          aria-hidden="true"
                          className="size-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: communityColor(stepNode.attributes.community, theme),
                          }}
                        />
                        <span translate="no">{stepNode.attributes.label}</span>
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <span className="hidden text-sm text-[var(--wb-muted)] xl:inline">← imports</span>
                {tracedChains.length > 1 && (
                  <fieldset
                    aria-label="Alternate shortest paths"
                    className="inline-flex items-center gap-0.5 rounded-[7px] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] p-0.5 text-sm"
                  >
                    <button
                      type="button"
                      aria-label="Previous shortest path"
                      onClick={() =>
                        setActivePathIndex(
                          (activePathIndex - 1 + tracedChains.length) % tracedChains.length,
                        )
                      }
                      className="grid size-6 place-items-center rounded-[5px] text-[var(--wb-muted)] hover:bg-[var(--wb-panel)] hover:text-[var(--wb-ink)]"
                    >
                      <ChevronLeft aria-hidden="true" className="size-3.5" />
                    </button>
                    <span className="px-1 text-sm tabular-nums">
                      {activePathIndex + 1}/{tracedChains.length}
                    </span>
                    <button
                      type="button"
                      aria-label="Next shortest path"
                      onClick={() =>
                        setActivePathIndex((activePathIndex + 1) % tracedChains.length)
                      }
                      className="grid size-6 place-items-center rounded-[5px] text-[var(--wb-muted)] hover:bg-[var(--wb-panel)] hover:text-[var(--wb-ink)]"
                    >
                      <ChevronRight aria-hidden="true" className="size-3.5" />
                    </button>
                  </fieldset>
                )}
                <button
                  type="button"
                  onClick={() => handleSelectNode(validTracedTargetId, { fly: true })}
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-[var(--wb-accent)]/40 bg-[var(--wb-accent-soft)] px-2 text-sm font-medium text-[var(--wb-accent)] hover:opacity-85"
                >
                  <span>Inspect</span>
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Clear dependency trace"
                  title="Clear trace"
                  onClick={() => onTraceTarget(null)}
                  className="grid size-7 place-items-center rounded-[7px] text-[var(--wb-muted)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)]"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>
            </section>
          )}

        {/* Desktop Hover Readout Card */}
        {desktop && hoveredNode !== undefined && validTracedTargetId === null && (
          <div
            aria-live="polite"
            className="pointer-events-none absolute top-3 right-4 z-10 w-68 rounded-[10px] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)]/95 px-3 py-2.5 shadow-[var(--shadow)] backdrop-blur-xs"
          >
            <div className="flex items-center gap-2 text-sm">
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{
                  backgroundColor: communityColor(hoveredNode.attributes.community, theme),
                }}
              />
              <strong translate="no" className="min-w-0 flex-1 truncate font-semibold">
                {hoveredNode.attributes.label}
              </strong>
              <span className="shrink-0 text-sm text-[var(--wb-muted)]">
                {formatNodeKindLabel(hoveredNode.attributes.kind)}
              </span>
            </div>
            {hoveredNode.attributes.path.length > 0 && (
              <code
                translate="no"
                className="mt-0.5 block truncate font-mono text-sm text-[var(--wb-muted)]"
              >
                {hoveredNode.attributes.path}
              </code>
            )}
            <div className="mt-1.5 flex items-center gap-3 text-sm text-[var(--wb-ink)] tabular-nums">
              {hoveredNode.attributes.metrics !== undefined && (
                <span>{hoveredNode.attributes.metrics.loc.toLocaleString()} lines</span>
              )}
              {hoveredNode.attributes.importsIn !== undefined && (
                <span>{hoveredNode.attributes.importsIn} in</span>
              )}
              {hoveredNode.attributes.importsOut !== undefined && (
                <span>{hoveredNode.attributes.importsOut} out</span>
              )}
            </div>
            {hoverRelation.length > 0 && (
              <div className="mt-2 flex items-center gap-1.5 border-t border-[var(--wb-line)] pt-1.5 text-sm font-medium text-[var(--wb-edge-trace)]">
                <Route aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{hoverRelation}</span>
              </div>
            )}
          </div>
        )}

        {/* Medium-desktop overlay drawer for File Tree */}
        {desktop && !dockedTree && treeOpen && fileTreeElement !== null && (
          <aside
            aria-label="File explorer"
            className="absolute inset-y-0 left-0 z-20 w-[268px] border-r border-[var(--wb-line-strong)] bg-[var(--wb-panel)] shadow-[var(--shadow)]"
          >
            {fileTreeElement}
          </aside>
        )}

        {/* Bottom-left Camera Dock */}
        {graph !== null && (
          <fieldset
            aria-label="Graph camera controls"
            className="absolute bottom-2 left-2 z-10 flex items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)]/95 p-1 shadow-[var(--shadow)] backdrop-blur-xs sm:bottom-4 sm:left-4"
          >
            <button
              type="button"
              aria-label="Zoom out"
              title="Zoom out"
              onClick={() => cameraRef.current?.zoomOut()}
              className={HUD_BUTTON_CLASS}
            >
              <Minus aria-hidden="true" className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Fit view"
              title="Fit view"
              onClick={() => cameraRef.current?.fitView()}
              className={HUD_BUTTON_CLASS}
            >
              Fit view
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              title="Zoom in"
              onClick={() => cameraRef.current?.zoomIn()}
              className={HUD_BUTTON_CLASS}
            >
              <Plus aria-hidden="true" className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Focus selection"
              title="Focus selection"
              disabled={!selectedVisible}
              onClick={onFocusSelection}
              className={HUD_BUTTON_CLASS}
            >
              <Crosshair aria-hidden="true" className="size-4" />
              <span className="hidden sm:inline">Focus</span>
            </button>
            <button
              type="button"
              aria-label="Reset view"
              title="Reset view"
              onClick={onReset}
              className={HUD_BUTTON_CLASS}
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          </fieldset>
        )}

        {/* Bottom-right Directional Edge Key & Node/Edge Count */}
        {graph !== null && (
          <div
            data-scope={scope}
            className="wb-key pointer-events-none absolute right-4 bottom-4 z-[8] hidden items-center gap-3 sm:flex"
          >
            {selectedNode && (
              <section
                aria-label="Edge direction legend"
                className="flex items-center gap-3 rounded-[8px] border border-[var(--wb-line)] bg-[var(--wb-panel)]/90 px-2.5 py-1 text-sm text-[var(--wb-muted)] backdrop-blur-xs"
              >
                {activeChain !== null && validTracedTargetId !== null ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 text-[var(--wb-ink)]">
                      <span
                        aria-hidden="true"
                        className="inline-block h-1 w-3 rounded-full"
                        style={{ backgroundColor: dirColors.tracePrimary }}
                      />
                      Traced chain ({activeChain.length - 1}{' '}
                      {activeChain.length - 1 === 1 ? 'hop' : 'hops'})
                    </span>
                    {tracedChains.length > 1 && (
                      <span className="hidden items-center gap-1.5 sm:inline-flex">
                        <span
                          aria-hidden="true"
                          className="inline-block h-1 w-3 rounded-full"
                          style={{ backgroundColor: dirColors.traceAlt }}
                        />
                        Alternate
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block h-1 w-3 rounded-full"
                        style={{ backgroundColor: dirColors.out }}
                      />
                      Imports
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block h-1 w-3 rounded-full"
                        style={{ backgroundColor: dirColors.in }}
                      />
                      Imported by
                    </span>
                  </>
                )}
              </section>
            )}
            <span className="hidden text-sm text-[var(--wb-muted)] tabular-nums lg:inline">
              {visibleCount.toLocaleString()} nodes · {visibleEdgeCount.toLocaleString()} edges
            </span>
          </div>
        )}
      </div>

      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {liveSummary}
      </div>
    </section>
  );

  const railTabs: readonly {
    readonly id: RailTab;
    readonly label: string;
    readonly icon: ReactNode;
    readonly mobileOnly: boolean;
  }[] = [
    {
      id: 'details',
      label: 'Details',
      icon: <PanelRight aria-hidden="true" className="size-4" />,
      mobileOnly: false,
    },
    {
      id: 'files',
      label: 'Files',
      icon: <FolderTree aria-hidden="true" className="size-4" />,
      mobileOnly: true,
    },
    {
      id: 'ask',
      label: 'Ask',
      icon: <Sparkles aria-hidden="true" className="size-4" />,
      mobileOnly: false,
    },
    {
      id: 'history',
      label: 'History',
      icon: <History aria-hidden="true" className="size-4" />,
      mobileOnly: false,
    },
  ];

  const railNavigation = (
    <div
      role="tablist"
      aria-label="Workspace panel"
      className={
        desktop
          ? 'flex h-12 shrink-0 items-center gap-1 border-b border-[var(--wb-line)] px-3'
          : 'flex min-w-0 items-center gap-1'
      }
    >
      {railTabs
        .filter((tab) => !tab.mobileOnly || !desktop)
        .map((tab) => {
          const active = effectiveRailTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setRailTab(tab.id);
                if (!desktop) changeDetent('expanded', false);
              }}
              className={`relative inline-flex min-h-11 sm:min-h-10 items-center gap-1.5 px-1.5 sm:px-2.5 text-sm font-medium transition-[color] duration-[140ms] ${
                active
                  ? 'text-[var(--wb-accent)]'
                  : 'text-[var(--wb-muted)] hover:text-[var(--wb-ink)]'
              }`}
            >
              {desktop && tab.icon}
              <span>{tab.label}</span>
              {desktop && tab.id === 'history' && historyNodes.length > 0 && (
                <span className="rounded-full bg-[var(--wb-surface)] px-1.5 text-sm text-[var(--wb-muted)] tabular-nums">
                  {historyNodes.length}
                </span>
              )}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 bottom-0 left-1.5 h-0.5 rounded-t bg-[var(--wb-accent)]"
                />
              )}
            </button>
          );
        })}
    </div>
  );

  const railContent = (
    <>
      {focusLabel !== null && (
        <div
          className={
            desktop
              ? 'flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wb-line)] bg-[var(--wb-accent-soft)] px-4 py-2'
              : 'mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--wb-line)] bg-[var(--wb-accent-soft)] px-3 py-2'
          }
        >
          <span className="text-sm font-medium text-[var(--wb-ink)]">
            Focused {focusedIds.length}: {focusLabel}
          </span>
          <button
            type="button"
            onClick={() => clearFocus()}
            className="inline-flex min-h-9 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color] hover:bg-[var(--wb-surface)]"
          >
            Clear focus
          </button>
        </div>
      )}

      {/* Details Tab */}
      {effectiveRailTab === 'details' && (
        <div
          ref={desktopDetailsRef}
          className={
            desktop
              ? 'wb-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-py-4 px-4 pb-6'
              : 'px-3 pb-4'
          }
        >
          {selectedNode !== undefined && selectedNodeId !== null && graph !== null ? (
            <>
              {!selectedVisible && (
                <div className="my-3 flex flex-wrap items-center gap-x-3 rounded-[var(--radius-sm)] bg-[var(--wb-accent-soft)] px-3 text-sm">
                  {selectedNode.attributes.kind === 'repo' ? (
                    <p className="py-2">The repository root is available in Details only.</p>
                  ) : (
                    <>
                      <p className="py-2">This node is hidden by the current filters.</p>
                      <button
                        type="button"
                        onClick={revealSelection}
                        className="min-h-11 font-semibold underline underline-offset-4"
                      >
                        Show in graph
                      </button>
                    </>
                  )}
                </div>
              )}
              <NodeInspector
                graph={graph}
                view={view}
                nodeId={selectedNodeId}
                scope={scope}
                blastAnalysis={blastAnalysis}
                tracedTargetId={validTracedTargetId}
                tracedChains={tracedChains}
                activePathIndex={activePathIndex}
                onClose={closeInspector}
                onToggleScope={onToggleScope}
                onTraceTarget={onTraceTarget}
                onSelectPathIndex={setActivePathIndex}
                onSelectNode={(nextId) => handleSelectNode(nextId, { fly: false })}
                onFlyToNode={(targetId) => cameraRef.current?.flyToNode(targetId)}
                onRevealInTree={onRevealInTree}
                onFocusNodes={(ids) => cameraRef.current?.focusNodes(ids)}
              />
            </>
          ) : (
            <div className="py-6 text-sm text-[var(--wb-muted)]">
              <p>
                Select a file from the file tree or click any node in the graph to inspect its
                dependencies and blast radius.
              </p>
              {insights?.starterNode !== null && insights?.starterNode !== undefined && (
                <button
                  type="button"
                  onClick={() => handleSelectNode(insights.starterNode?.key ?? '', { fly: true })}
                  className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 text-sm font-medium text-[var(--wb-ink)] hover:bg-[var(--wb-panel-alt)]"
                >
                  <span>Inspect top hub ({insights.starterNode.attributes.label})</span>
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Mobile Files Tab */}
      {effectiveRailTab === 'files' && !desktop && (
        <div className="flex min-h-0 flex-1 flex-col">{fileTreeElement}</div>
      )}

      {/* History Tab */}
      {effectiveRailTab === 'history' && (
        <div
          className={
            desktop
              ? 'wb-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4'
              : 'px-3 py-3'
          }
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-body font-semibold tracking-[-0.02em]">Recently inspected</h2>
            {historyNodes.length > 0 && (
              <button
                type="button"
                onClick={clearHistory}
                className="rounded-[6px] px-2 py-1 text-sm font-medium text-[var(--wb-accent)] hover:bg-[var(--wb-accent-soft)]"
              >
                Clear
              </button>
            )}
          </div>
          {historyNodes.length === 0 ? (
            <p className="text-sm text-[var(--wb-muted)]">
              Select another node to start your investigation trail.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--wb-line)] border-y border-[var(--wb-line)]">
              {historyNodes.map((node) => (
                <li key={node.key}>
                  <button
                    type="button"
                    onClick={() => handleSelectNode(node.key, { fly: true })}
                    onPointerEnter={(event) => {
                      if (event.pointerType === 'mouse') setHovered(node.key);
                    }}
                    onPointerLeave={() => setHovered(null)}
                    title={node.attributes.path || node.attributes.label}
                    className="flex min-h-11 w-full items-center gap-2.5 px-1.5 py-1.5 text-left transition-[background-color] duration-[120ms] hover:bg-[var(--wb-surface)]"
                  >
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: communityColor(node.attributes.community, theme) }}
                    />
                    <span className="min-w-0 flex-1" translate="no">
                      <span className="block truncate text-sm font-medium text-[var(--wb-ink)]">
                        {node.attributes.label}
                      </span>
                      <span className="block truncate text-sm text-[var(--wb-muted)]">
                        {node.attributes.path || formatNodeKindLabel(node.attributes.kind)}
                      </span>
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4 shrink-0 text-[var(--wb-muted)]"
                    />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Ask Tab — stays mounted so streaming and answer history survive tab switches */}
      <div
        data-short-rail-scroller={desktop ? '' : undefined}
        className={
          effectiveRailTab !== 'ask'
            ? 'hidden'
            : desktop
              ? 'wb-scroll min-h-0 flex-1 p-4 [@media(max-height:520px)]:overflow-y-auto [@media(max-height:520px)]:overscroll-contain'
              : 'px-3 pt-3 pb-4'
        }
      >
        <AskRail
          view={view}
          graph={graph}
          selectedNodeId={selectedNodeId}
          onFocusGraph={onFocusGraph}
          onSelectNode={(id) => {
            selectNode(id);
            setRailTab('ask');
            updateSearch({ node: id, trace: undefined });
          }}
          onOpenBlastView={onOpenBlastView}
          onActivity={!desktop ? () => changeDetent('expanded', false) : undefined}
        />
      </div>
    </>
  );

  return (
    <main
      aria-label={activeView === 'summary' ? 'Analysis summary' : 'Graph workspace'}
      data-view={activeView}
      className="wb-shell relative z-10 flex h-dvh w-full flex-col overflow-hidden bg-[var(--wb-bg)] text-[var(--wb-ink)]"
    >
      <a
        href="#workbench-stage"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[var(--radius-sm)] focus:border focus:border-[var(--wb-line-strong)] focus:bg-[var(--wb-panel)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--wb-ink)] focus:shadow-[var(--shadow)]"
      >
        Skip to main view
      </a>

      {activeView === 'summary' && <SummarySky />}
      <header className="wb-head">
        <div className="wb-top">
          <Link to="/" aria-label="gitg — New analysis" title="New analysis" className="wb-brand">
            <Wordmark />
          </Link>
          {activeView === 'graph' && (
            <>
              <h1
                translate="no"
                title={view.repository.fullName}
                className="min-w-0 flex-1 truncate text-body font-semibold"
              >
                {view.repository.fullName}
              </h1>
              <span title={`Commit ${view.commitSha}`} className="wb-sha">
                <GitBranch aria-hidden="true" className="size-3.5" />
                <span>{shortSha(view.commitSha)}</span>
              </span>
            </>
          )}
          {activeView === 'graph' && graph !== null && (
            <GraphToolbar
              graph={graph}
              filter={filter}
              overlay={overlay}
              treeOpen={treeOpen}
              showTreeToggle={desktop}
              scope={scope}
              impactLayout={impactLayout}
              affectedCount={affectedCount}
              areas={areas}
              activeCommunities={activeCommunitySet}
              lockedCommunity={selectedNode?.attributes.community}
              onToggleTree={() => setTreeOpen((open) => !open)}
              onExitScope={onExitScope}
              onImpactLayoutChange={onImpactLayoutChange}
              onToggleCommunity={(community) =>
                toggleCommunity(community, allCommunityIds, selectedNode?.attributes.community)
              }
              onResetCommunities={() => setActiveCommunities(null)}
              onFilterChange={onFilterChange}
              onOverlayChange={onOverlayChange}
              onResetFilters={onResetFilters}
              onSearchJump={onSearchJump}
            />
          )}

          <nav
            aria-label="Workspace view"
            className="flex shrink-0 items-center gap-0.5 rounded-[var(--radius-sm)] bg-[var(--wb-surface)] p-0.5"
          >
            <ViewLink
              view="summary"
              activeView={activeView}
              analysisId={view.id}
              address={address}
              label="Summary"
              icon={<ChartNoAxesColumn aria-hidden="true" className="hidden size-4 sm:block" />}
            />
            <ViewLink
              view="graph"
              activeView={activeView}
              analysisId={view.id}
              address={address}
              label="Graph"
              icon={<Network aria-hidden="true" className="hidden size-4 sm:block" />}
            />
          </nav>
          {desktop && activeView === 'graph' && (
            <button
              type="button"
              className="wb-panel-toggle"
              title={collapsed ? 'Open workspace panel' : 'Hide workspace panel'}
              aria-label={collapsed ? 'Open workspace panel' : 'Hide workspace panel'}
              aria-expanded={!collapsed}
              onClick={() => {
                if (collapsed) {
                  if (!selectedNode) setRailTab('ask');
                  showPanel();
                } else sidePanel.current?.collapse();
              }}
            >
              {collapsed ? (
                <>
                  <Sparkles aria-hidden="true" className="size-4" />
                  {selectedNode ? 'Panel' : 'Ask'}
                </>
              ) : (
                <PanelRightClose aria-hidden="true" className="size-4" />
              )}
            </button>
          )}
          <ThemeToggle />
        </div>
      </header>

      {activeView === 'summary' ? (
        <div
          id="workbench-stage"
          className="wb-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6"
        >
          <section aria-label="Analysis summary" className="mx-auto w-full max-w-[1232px]">
            <SummaryPanel
              view={view}
              graph={graph}
              graphPending={graphQuery.isLoading}
              insights={insights}
              onOpenNode={openNodeFromSummary}
              onOpenCommunity={openCommunityFromSummary}
              onOpenChain={openChainFromSummary}
            />
          </section>
        </div>
      ) : desktop ? (
        <div id="workbench-stage" className="flex min-h-0 flex-1 overflow-hidden">
          {dockedTree && treeOpen && fileTreeElement !== null && (
            <aside
              aria-label="File explorer"
              className="w-[248px] shrink-0 border-r border-[var(--wb-line)] bg-[var(--wb-panel)]"
            >
              {fileTreeElement}
            </aside>
          )}
          <div className="min-w-0 flex-1">
            <Group orientation="horizontal" className="h-full w-full">
              <Panel minSize="35%">{graphPane}</Panel>
              <Separator
                aria-label="Resize graph and inspector panels"
                className="group flex w-px shrink-0 cursor-col-resize items-center justify-center bg-[var(--wb-line)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-accent)] focus-visible:bg-[var(--wb-accent)]"
              >
                <span
                  aria-hidden="true"
                  className="h-9 w-0.5 rounded-full bg-[var(--wb-line-strong)] transition-[background-color] duration-[140ms] group-hover:bg-[var(--wb-accent-ink)] group-focus-visible:bg-[var(--wb-accent-ink)]"
                />
              </Separator>
              <Panel
                panelRef={sidePanel}
                collapsible
                defaultSize={startCollapsed && !selectedNode ? 0 : 368}
                minSize={300}
                maxSize="55%"
                onResize={(size) => setCollapsed(size.inPixels === 0)}
              >
                <section
                  aria-label="Ask and node details"
                  className="flex h-full min-h-0 flex-col bg-[var(--wb-panel)] text-[var(--wb-ink)]"
                >
                  {railNavigation}
                  {railContent}
                </section>
              </Panel>
            </Group>
          </div>
        </div>
      ) : (
        <div id="workbench-stage" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden">{graphPane}</div>
          <section
            aria-label="Workspace sheet"
            data-sheet-detent={sheetDetent}
            className={`flex shrink-0 flex-col overflow-hidden rounded-t-[var(--radius-md)] border-t border-[var(--wb-line-strong)] bg-[var(--wb-panel)] pb-[env(safe-area-inset-bottom)] text-[var(--wb-ink)] shadow-[0_-12px_32px_-16px_rgba(0,0,0,0.28)] transition-[height] duration-[200ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${
              sheetDetent === 'expanded' ? 'h-[430px] max-h-[60%]' : 'h-[184px] max-h-[44%]'
            }`}
          >
            <div
              onPointerDown={onSheetPointerDown}
              onPointerMove={onSheetPointerMove}
              onPointerUp={onSheetPointerEnd}
              onPointerCancel={onSheetPointerEnd}
              className="flex shrink-0 items-center justify-between gap-1 border-b border-[var(--wb-line)] px-1.5 py-1 touch-none select-none"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-1 w-5 max-[360px]:hidden shrink-0 rounded-full bg-[var(--wb-line-strong)]"
                />
                {railNavigation}
              </div>
              <button
                type="button"
                aria-label={sheetDetent === 'expanded' ? 'Collapse panel' : 'Expand panel'}
                aria-expanded={sheetDetent === 'expanded'}
                onClick={() => changeDetent(sheetDetent === 'expanded' ? 'peek' : 'expanded', true)}
                className="inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
              >
                {sheetDetent === 'expanded' ? 'Collapse' : 'Expand'}
              </button>
            </div>
            <section
              ref={mobileRailRef}
              aria-label="Ask and node details"
              data-rail-scroller=""
              className="wb-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-py-3"
            >
              {railContent}
            </section>
          </section>
        </div>
      )}
    </main>
  );
}
