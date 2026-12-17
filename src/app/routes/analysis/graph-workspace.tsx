import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowLeft, Moon, Plus, Sun } from 'lucide-react';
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
import { Group, Panel, Separator } from 'react-resizable-panels';
import type { AnalysisView } from '@/api/contracts';
import { useShellMode } from '@/app/shell-mode';
import type { GraphFocusRequest } from '@/modules/answer';
import { getAnalysisGraph } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import {
  filterFromSearchParams,
  type GraphFilter,
  type GraphOverlay,
  isNodeVisible,
  neighborsOf,
  nodesByKey,
  overlayFromSearchParams,
  parseGraphBody,
  resolveFocusGraph,
  resolveSheetDragDetent,
  resolveSheetFlickDetent,
  type SheetDetent,
  selectionHydrationKey,
  selectionUrlSync,
  serializeFileClassesParam,
  serializeNodeKindsParam,
  useGraphUiStore,
  visibleNodes,
} from '@/modules/graph';
import { type GraphCameraHandle, SigmaGraph } from '@/modules/graph/sigma-graph';
import { useThemeStore } from '@/modules/theme';
import { AskRail } from './ask-rail';
import { GraphToolbar } from './graph-toolbar';
import { NodeInspector } from './node-inspector';
import { SummaryPanel } from './summary-view';

export type WorkspaceView = 'graph' | 'summary';
export type { SheetDetent };

const WIDE_WORKSPACE = '(min-width: 1024px), (min-width: 720px) and (max-height: 520px)';

const HUD_BUTTON_CLASS =
  'inline-flex min-h-11 min-w-9 justify-center sm:min-h-9 items-center rounded-[7px] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45';

/** True for a text field, select or contenteditable host, where Escape belongs to the field. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function useDesktopLayout(): boolean {
  const [desktop, setDesktop] = useState(
    () => globalThis.matchMedia?.(WIDE_WORKSPACE).matches === true,
  );
  useEffect(() => {
    const query = globalThis.matchMedia?.(WIDE_WORKSPACE);
    if (query === undefined) return;
    const onChange = (event: MediaQueryListEvent): void => setDesktop(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return desktop;
}

function ViewLink({
  view,
  activeView,
  analysisId,
  label,
}: {
  readonly view: WorkspaceView;
  readonly activeView: WorkspaceView;
  readonly analysisId: string;
  readonly label: string;
}): ReactNode {
  const active = activeView === view;
  return (
    <Link
      to="/analyses/$analysisId"
      params={{ analysisId }}
      search={(prev) => ({ ...prev, view })}
      aria-current={active ? 'page' : undefined}
      className={
        active
          ? 'inline-flex min-h-11 sm:min-h-8 items-center rounded-[7px] bg-[var(--wb-accent)] px-3 text-sm font-medium text-[var(--wb-accent-ink)] transition-[transform] duration-[140ms] ease-[var(--ease)] active:scale-[0.97] motion-reduce:active:scale-100'
          : 'inline-flex min-h-11 sm:min-h-8 items-center rounded-[7px] px-3 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100'
      }
    >
      {label}
    </Link>
  );
}

export function GraphWorkspace({
  view,
  activeView,
}: {
  readonly view: AnalysisView;
  readonly activeView: WorkspaceView;
}): ReactNode {
  useShellMode('workbench');
  const desktop = useDesktopLayout();
  const theme = useThemeStore((state) => state.theme);
  const toggleTheme = useThemeStore((state) => state.toggleTheme);
  const epoch = useCredentialStore((state) => state.epoch);
  const selectedNodeId = useGraphUiStore((state) => state.selectedNodeId);
  const focusLabel = useGraphUiStore((state) => state.focusLabel);
  const focusedIds = useGraphUiStore((state) => state.focusedIds);
  const selectNode = useGraphUiStore((state) => state.selectNode);
  const clearFocus = useGraphUiStore((state) => state.clearFocus);
  const setFocus = useGraphUiStore((state) => state.setFocus);
  const resetGraph = useGraphUiStore((state) => state.reset);

  const [sheetDetent, setSheetDetent] = useState<SheetDetent>('peek');
  const [sheetStatus, setSheetStatus] = useState('');
  const [showQuestions, setShowQuestions] = useState(false);
  const mobileRailRef = useRef<HTMLElement | null>(null);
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
  const {
    kinds,
    classes,
    colorBy,
    sizeBy,
    node: urlNodeParam,
  } = useSearch({
    from: '/analyses/$analysisId',
  });
  const cameraRef = useRef<GraphCameraHandle | null>(null);
  const appliedNodeRef = useRef<string | null>(null);
  const pendingHydrateRef = useRef<string | null>(null);
  const filter = useMemo(() => filterFromSearchParams({ kinds, classes }), [kinds, classes]);
  const overlay = useMemo(() => overlayFromSearchParams({ colorBy, sizeBy }), [colorBy, sizeBy]);

  const changeDetent = useCallback((next: SheetDetent, announce = false): void => {
    setSheetDetent(next);
    if (announce) setSheetStatus(next === 'expanded' ? 'Panel expanded.' : 'Panel collapsed.');
  }, []);

  const updateSearch = useCallback(
    (
      patch: Partial<{
        node: string;
        kinds: string;
        classes: string;
        colorBy: 'community' | 'complexity';
        sizeBy: 'imports' | 'complexity';
      }>,
    ): void => {
      void navigate({
        to: '/analyses/$analysisId',
        params: { analysisId: view.id },
        search: (prev) => ({ ...prev, view: prev.view ?? 'graph', ...patch }),
        replace: true,
      });
    },
    [navigate, view.id],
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
  const onReset = useCallback((): void => {
    // Keep the outgoing node marked applied: the navigate below lands
    // asynchronously, and the hydrate effect must not re-select it from the
    // stale URL param in between.
    appliedNodeRef.current =
      urlNodeParam === undefined ? null : selectionHydrationKey(view.id, urlNodeParam);
    pendingHydrateRef.current = null;
    resetGraph();
    setShowQuestions(false);
    setSheetDetent('peek');
    updateSearch({
      node: undefined,
      kinds: undefined,
      classes: undefined,
      colorBy: undefined,
      sizeBy: undefined,
    });
    cameraRef.current?.fitView();
  }, [resetGraph, updateSearch, urlNodeParam, view.id]);

  useEffect(() => {
    // Fresh ephemeral state per analysis address (the id is the dep).
    void view.id;
    resetGraph();
    setShowQuestions(false);
    setSheetDetent('peek');
    return () => resetGraph();
  }, [resetGraph, view.id]);

  // Escape returns to the full overview and collapses the mobile sheet. Keys
  // typed into a field (search, Ask input) or composing via an IME stay there.
  useEffect(() => {
    if (activeView !== 'graph') return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (isEditableTarget(event.target) && (event.target as HTMLElement).id !== 'graph-search') {
        return;
      }
      selectNode(null);
      clearFocus();
      setShowQuestions(false);
      setSheetDetent('peek');
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [activeView, selectNode, clearFocus]);

  const graphQuery = useQuery({
    queryKey: ['analysis-graph', view.id, epoch],
    queryFn: ({ signal }) => getAnalysisGraph(view.id, { token: currentToken(), signal }),
    retry: false,
    staleTime: 60_000,
    enabled: activeView === 'graph',
  });
  const graph = useMemo(
    () => (graphQuery.data === undefined ? null : parseGraphBody(graphQuery.data)),
    [graphQuery.data],
  );
  const byKey = useMemo(() => (graph === null ? new Map() : nodesByKey(graph.nodes)), [graph]);

  const visibleCount = useMemo(
    () => (graph === null ? 0 : visibleNodes(graph, filter).length),
    [graph, filter],
  );
  const selectedNode = selectedNodeId === null ? undefined : byKey.get(selectedNodeId);
  const selectedVisible = selectedNode !== undefined && isNodeVisible(selectedNode, filter);
  const detailsOpen = selectedNode !== undefined && !showQuestions;

  useEffect(() => {
    if (!desktop && selectedNodeId !== null) setSheetDetent('expanded');
  }, [desktop, selectedNodeId]);

  const detailsNodeId = detailsOpen ? selectedNodeId : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset scroll when the displayed node or panel changes.
  useEffect(() => {
    if (mobileRailRef.current !== null) mobileRailRef.current.scrollTop = 0;
  }, [detailsNodeId]);

  // Hydrate the shared-link selection once the graph arrives. Declared before
  // the store→URL sync below: it records the pending key synchronously so the
  // sync effect (same commit, stale closure) cannot clear the incoming node.
  useEffect(() => {
    if (activeView !== 'graph' || graph === null || urlNodeParam === undefined) return;
    const key = selectionHydrationKey(view.id, urlNodeParam);
    if (appliedNodeRef.current === key) return;
    appliedNodeRef.current = key;
    if (byKey.has(urlNodeParam) && selectedNodeId !== urlNodeParam) {
      pendingHydrateRef.current = key;
      selectNode(urlNodeParam);
    }
  }, [activeView, graph, urlNodeParam, view.id, byKey, selectedNodeId, selectNode]);

  // Selection is the one store field mirrored into the URL (replace, so the
  // back button never replays every click). Runs only once the graph loaded.
  // While a hydration for the current URL is pending the sync waits, even
  // when a stale node is still selected (`selectionUrlSync` documents the
  // A -> B sequence that would otherwise write A back).
  useEffect(() => {
    if (activeView !== 'graph' || graph === null) return;
    const urlNode = urlNodeParam ?? null;
    const next = selectionUrlSync({
      viewId: view.id,
      activeView,
      selectedNodeId,
      urlNodeId: urlNode,
      pendingHydrateKey: pendingHydrateRef.current,
    });
    if (next === 'settled') {
      pendingHydrateRef.current = null;
      return;
    }
    if (next === 'wait') return;
    updateSearch({ node: selectedNodeId ?? undefined });
  }, [activeView, graph, selectedNodeId, urlNodeParam, view.id, updateSearch]);

  const onSearchJump = useCallback(
    (nodeId: string): void => {
      setShowQuestions(false);
      selectNode(nodeId);
      cameraRef.current?.flyToNode(nodeId);
    },
    [selectNode],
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
      // A miss leaves the camera stationary: clear any stale slice instead
      // of highlighting nothing under a focused label.
      if (result.ids.length === 0) {
        clearFocus();
        return;
      }
      setFocus(result.ids, result.label);
      cameraRef.current?.focusNodes(result.ids);
    },
    [graph, setFocus, clearFocus, view.diagnostics],
  );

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

  const selectedLabel = selectedNode?.attributes.label;
  const closeInspector = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    selectNode(null);
    clearFocus();
    setShowQuestions(false);
    if (!desktop) changeDetent('peek');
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

  const liveSummary = [
    selectedLabel !== undefined ? `Selected ${selectedLabel}.` : '',
    focusLabel !== null ? `Focused ${focusedIds.length} nodes: ${focusLabel}.` : '',
    sheetStatus,
  ]
    .filter(Boolean)
    .join(' ');

  const graphPane = (
    <section
      aria-label="Repository graph"
      className="relative h-full w-full overflow-hidden bg-[var(--wb-canvas)] [background-image:radial-gradient(color-mix(in_srgb,var(--wb-line)_68%,transparent)_1px,transparent_1px)] [background-size:20px_20px]"
    >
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
          onSelect={(nodeId) => {
            setShowQuestions(false);
            if (!desktop && nodeId === null) changeDetent('peek', false);
          }}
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
      {graph !== null && (
        <fieldset
          aria-label="Graph camera controls"
          className="absolute bottom-2 left-2 z-10 sm:bottom-4 sm:left-4 flex items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)]/95 p-1 shadow-[var(--shadow)]"
        >
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => cameraRef.current?.zoomIn()}
            className={HUD_BUTTON_CLASS}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => cameraRef.current?.zoomOut()}
            className={HUD_BUTTON_CLASS}
          >
            −
          </button>
          <button
            type="button"
            aria-label="Focus selection"
            disabled={!selectedVisible}
            onClick={onFocusSelection}
            className={HUD_BUTTON_CLASS}
          >
            Focus<span className="hidden sm:inline">&nbsp;selection</span>
          </button>
          <button
            type="button"
            aria-label="Fit view"
            onClick={() => cameraRef.current?.fitView()}
            className={HUD_BUTTON_CLASS}
          >
            Fit view
          </button>
          <button
            type="button"
            aria-label="Reset view"
            onClick={onReset}
            className={HUD_BUTTON_CLASS}
          >
            Reset
          </button>
        </fieldset>
      )}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {liveSummary}
      </div>
    </section>
  );

  const railContent = (
    <>
      {focusLabel !== null && (
        <div
          className={
            desktop
              ? 'flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wb-line)] bg-[var(--wb-accent-soft)] px-4 py-2'
              : 'mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--wb-line)] bg-[var(--wb-accent-soft)] px-3 py-2'
          }
        >
          <span className="text-sm font-medium text-[var(--wb-ink)]">
            Focused {focusedIds.length}: {focusLabel}
          </span>
          <button
            type="button"
            onClick={() => clearFocus()}
            className="inline-flex min-h-11 sm:min-h-9 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)] px-3 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] active:scale-[0.97] motion-reduce:active:scale-100"
          >
            Clear focus
          </button>
        </div>
      )}
      {detailsOpen && selectedNode !== undefined && selectedNodeId !== null && graph !== null && (
        <div
          className={
            desktop
              ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-py-4 px-4 pb-4'
              : 'px-3 pb-3'
          }
        >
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
            onClose={closeInspector}
            onFocusNodes={(ids) => cameraRef.current?.focusNodes(ids)}
          />
        </div>
      )}
      <div
        data-short-rail-scroller={desktop ? '' : undefined}
        className={
          detailsOpen
            ? 'hidden'
            : desktop
              ? 'min-h-0 flex-1 p-4 [@media(max-height:520px)]:overflow-y-auto [@media(max-height:520px)]:overscroll-contain'
              : 'px-3 pt-3'
        }
      >
        <AskRail
          view={view}
          graph={graph}
          onFocusGraph={onFocusGraph}
          onSelectNode={(id) => {
            setShowQuestions(true);
            selectNode(id);
          }}
          onActivity={!desktop ? () => changeDetent('expanded', false) : undefined}
        />
      </div>
    </>
  );

  const railNavigation = selectedNode !== undefined && (
    <fieldset
      aria-label="Workspace panel"
      className={
        desktop ? 'flex gap-3 border-b border-[var(--wb-line)] px-3' : 'flex min-w-0 gap-2'
      }
    >
      <button
        type="button"
        aria-pressed={detailsOpen}
        onClick={() => setShowQuestions(false)}
        className="min-h-11 border-b-2 border-transparent px-1 text-sm font-semibold hover:text-[var(--wb-accent)] aria-pressed:border-[var(--wb-accent)]"
      >
        Details
      </button>
      <button
        type="button"
        aria-pressed={!detailsOpen}
        onClick={() => setShowQuestions(true)}
        className="min-h-11 border-b-2 border-transparent px-1 text-sm font-semibold hover:text-[var(--wb-accent)] aria-pressed:border-[var(--wb-accent)]"
      >
        Questions
      </button>
    </fieldset>
  );

  return (
    <main
      aria-label={activeView === 'summary' ? 'Analysis summary' : 'Graph workspace'}
      className="wb-shell relative z-10 flex h-dvh w-full flex-col overflow-hidden bg-[var(--wb-bg)] text-[var(--wb-ink)]"
    >
      <a
        href="#workbench-stage"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[var(--radius-sm)] focus:border focus:border-[var(--wb-line-strong)] focus:bg-[var(--wb-panel)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--wb-ink)] focus:shadow-[var(--shadow)]"
      >
        Skip to main view
      </a>

      <header className="shrink-0 border-b border-[var(--wb-line)] bg-[var(--wb-panel)] px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 py-1.5 sm:gap-3">
          <Link
            to="/"
            aria-label="gitg home"
            translate="no"
            className="hidden shrink-0 rounded-sm text-lg font-bold tracking-tight text-[var(--wb-ink)] sm:block"
          >
            git<span className="text-[var(--wb-accent)]">g</span>
          </Link>
          <Link
            to="/"
            aria-label="← New analysis"
            title="New analysis"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-sm font-medium hover:bg-[var(--wb-surface)] sm:h-9 sm:w-auto sm:gap-1.5 sm:px-2"
          >
            <ArrowLeft aria-hidden="true" className="hidden size-4 sm:block" />
            <Plus aria-hidden="true" className="size-5 sm:hidden" />
            <span className="hidden sm:inline">New analysis</span>
          </Link>
          {activeView === 'graph' ? (
            <h1
              translate="no"
              className="min-w-0 flex-1 truncate text-body font-semibold tracking-[-0.015em]"
            >
              {view.repository.fullName}
            </h1>
          ) : (
            <span
              translate="no"
              className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--wb-muted)]"
            >
              {view.repository.fullName}
            </span>
          )}
          <nav
            aria-label="Workspace view"
            className="flex shrink-0 items-center gap-0.5 rounded-[var(--radius-sm)] bg-[var(--wb-surface)] p-0.5"
          >
            <ViewLink view="summary" activeView={activeView} analysisId={view.id} label="Summary" />
            <ViewLink view="graph" activeView={activeView} analysisId={view.id} label="Graph" />
          </nav>
          <button
            type="button"
            aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            onClick={toggleTheme}
            className="grid size-11 shrink-0 place-items-center rounded-[var(--radius-sm)] hover:bg-[var(--wb-surface)] sm:size-9"
          >
            {theme === 'dark' ? (
              <Sun aria-hidden="true" className="size-4" />
            ) : (
              <Moon aria-hidden="true" className="size-4" />
            )}
          </button>
        </div>
      </header>

      {activeView === 'graph' && graph !== null && (
        <GraphToolbar
          graph={graph}
          filter={filter}
          overlay={overlay}
          visibleCount={visibleCount}
          onFilterChange={onFilterChange}
          onOverlayChange={onOverlayChange}
          onSearchJump={onSearchJump}
        />
      )}

      {activeView === 'summary' ? (
        <div
          id="workbench-stage"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-6"
        >
          <section
            aria-label="Analysis summary"
            className="mx-auto w-full max-w-[1160px] fit:flex fit:h-full fit:min-h-0 fit:flex-col"
          >
            <SummaryPanel view={view} />
          </section>
        </div>
      ) : desktop ? (
        <div id="workbench-stage" className="min-h-0 flex-1 overflow-hidden">
          <Group orientation="horizontal" className="h-full w-full">
            <Panel defaultSize={65} minSize={35}>
              {graphPane}
            </Panel>
            <Separator
              aria-label="Resize graph and inspector panels"
              className="group flex w-2 shrink-0 cursor-col-resize items-center justify-center bg-[var(--wb-line)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-accent)] focus-visible:bg-[var(--wb-accent)]"
            >
              <span
                aria-hidden="true"
                className="h-9 w-0.5 rounded-full bg-[var(--wb-line-strong)] transition-[background-color] duration-[140ms] group-hover:bg-[var(--wb-accent-ink)] group-focus-visible:bg-[var(--wb-accent-ink)]"
              />
            </Separator>
            <Panel defaultSize={35} minSize={24}>
              <section
                aria-label="Ask and node details"
                className="flex h-full min-h-0 flex-col bg-[var(--wb-panel)] text-[var(--wb-ink)]"
              >
                {railNavigation || (
                  <h2 className="border-b border-[var(--wb-line)] px-4 py-3 text-sm font-semibold">
                    Ask gitg
                  </h2>
                )}
                {railContent}
              </section>
            </Panel>
          </Group>
        </div>
      ) : (
        <div id="workbench-stage" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden">{graphPane}</div>
          <section
            aria-label="Workspace sheet"
            data-sheet-detent={sheetDetent}
            className={`flex shrink-0 flex-col overflow-hidden rounded-t-[var(--radius-md)] border-t border-[var(--wb-line-strong)] bg-[var(--wb-panel)] pb-[env(safe-area-inset-bottom)] text-[var(--wb-ink)] shadow-[0_-12px_32px_-16px_rgba(0,0,0,0.28)] transition-[height] duration-[200ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${
              sheetDetent === 'expanded' ? 'h-[430px] max-h-[58%]' : 'h-[184px] max-h-[44%]'
            }`}
          >
            <div
              onPointerDown={onSheetPointerDown}
              onPointerMove={onSheetPointerMove}
              onPointerUp={onSheetPointerEnd}
              onPointerCancel={onSheetPointerEnd}
              className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--wb-line)] px-3 py-1.5 touch-none select-none"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-1 w-8 shrink-0 rounded-full bg-[var(--wb-line-strong)]"
                />
                {railNavigation || <span className="truncate text-sm font-medium">Ask gitg</span>}
              </div>
              <button
                type="button"
                aria-expanded={sheetDetent === 'expanded'}
                onClick={() => changeDetent(sheetDetent === 'expanded' ? 'peek' : 'expanded', true)}
                className="inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
              >
                {sheetDetent === 'expanded' ? 'Collapse panel' : 'Expand panel'}
              </button>
            </div>
            <section
              ref={mobileRailRef}
              aria-label="Ask and node details"
              data-rail-scroller=""
              className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-py-3"
            >
              {railContent}
            </section>
          </section>
        </div>
      )}
    </main>
  );
}
