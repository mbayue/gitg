import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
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
} from '@/modules/graph';
import { type GraphCameraHandle, SigmaGraph } from '@/modules/graph/sigma-graph';
import { useThemeStore } from '@/modules/theme';
import { AskRail } from './ask-rail';
import { GraphToolbar } from './graph-toolbar';
import { NodeInspector } from './node-inspector';
import { SummaryPanel } from './summary-view';

/**
 * The completed-analysis Workbench: full-viewport architectural workspace with
 * a unified top bar (`[ Summary | Graph ]` + theme switcher), crisp segmented
 * graph controls, desktop resizable 65/35 split (with floating bottom-left
 * camera HUD), and a 390x844 mobile two-detent bottom sheet (`peek` /
 * `expanded`). Deterministic state lives in router search params; `Question`s
 * never enter the URL.
 */

export type WorkspaceView = 'graph' | 'summary';
export type { SheetDetent };

const HUD_BUTTON_CLASS =
  'inline-flex min-h-9 items-center rounded-[7px] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)] active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45';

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
    () => globalThis.matchMedia?.('(min-width: 1024px)').matches === true,
  );
  useEffect(() => {
    const query = globalThis.matchMedia?.('(min-width: 1024px)');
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
  useShellMode(activeView === 'summary' ? 'sky-only' : 'workbench');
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
    setSheetDetent('peek');
    return () => resetGraph();
  }, [resetGraph, view.id]);

  // Escape returns to the full overview and collapses the mobile sheet. Keys
  // typed into a field (search, Ask input) or composing via an IME stay there.
  useEffect(() => {
    if (activeView !== 'graph') return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (isEditableTarget(event.target)) return;
      selectNode(null);
      clearFocus();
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

  // Selecting a node brings the inspector forward on mobile automatically.
  useEffect(() => {
    if (!desktop && selectedNodeId !== null) setSheetDetent('expanded');
  }, [desktop, selectedNodeId]);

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
      selectNode(nodeId);
      cameraRef.current?.flyToNode(nodeId);
    },
    [selectNode],
  );

  const onFocusSelection = useCallback((): void => {
    if (graph === null || selectedNodeId === null) return;
    const { incoming, outgoing } = neighborsOf(graph, selectedNodeId);
    cameraRef.current?.focusNodes([selectedNodeId, ...incoming, ...outgoing]);
  }, [graph, selectedNodeId]);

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

  const selectedLabel =
    selectedNodeId === null
      ? null
      : (byKey.get(selectedNodeId)?.attributes.label ?? selectedNodeId);

  const liveSummary = [
    selectedLabel !== null ? `Selected ${selectedLabel}.` : '',
    focusLabel !== null ? `Focused ${focusedIds.length} nodes: ${focusLabel}.` : '',
    sheetStatus,
  ]
    .filter(Boolean)
    .join(' ');

  const graphPane = (
    <section
      aria-label="Repository graph"
      className="relative h-full w-full overflow-hidden bg-[var(--wb-canvas)]"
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
      {graph !== null && (
        <SigmaGraph
          graph={graph}
          filter={filter}
          overlay={overlay}
          onSelect={(nodeId) => {
            if (!desktop && nodeId === null) changeDetent('peek', false);
          }}
          ref={cameraRef}
        />
      )}
      {/* Floating bottom-left camera HUD on desktop so the top toolbar stays 1-row. */}
      {desktop && graph !== null && (
        <fieldset
          aria-label="Graph camera controls"
          className="absolute bottom-4 left-4 z-10 flex items-center gap-0.5 rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-panel)]/95 p-1 shadow-[var(--shadow)]"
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
            disabled={selectedNodeId === null}
            onClick={onFocusSelection}
            className={HUD_BUTTON_CLASS}
          >
            Focus selection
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
      {selectedNodeId !== null && graph !== null && (
        <div
          className={
            desktop
              ? 'max-h-[48%] shrink-0 overflow-y-auto overscroll-contain scroll-py-3 border-b border-[var(--wb-line)] bg-[var(--wb-surface)]/30 px-4 pb-4'
              : '-mx-3 -mt-3 mb-3 border-b border-[var(--wb-line)] bg-[var(--wb-surface)]/30 px-3 pb-3'
          }
        >
          <NodeInspector
            graph={graph}
            view={view}
            nodeId={selectedNodeId}
            onFocusNodes={(ids) => cameraRef.current?.focusNodes(ids)}
          />
        </div>
      )}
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
      <div className={desktop ? 'min-h-0 flex-1 p-4' : 'shrink-0'}>
        <AskRail
          view={view}
          graph={graph}
          onFocusGraph={onFocusGraph}
          onActivity={!desktop ? () => changeDetent('expanded', false) : undefined}
        />
      </div>
    </>
  );

  return (
    <main
      aria-label={activeView === 'summary' ? 'Analysis summary' : 'Graph workspace'}
      className={`wb-shell relative z-10 flex h-dvh w-full flex-col overflow-hidden text-[var(--wb-ink)] ${
        activeView === 'summary' ? 'bg-transparent' : 'bg-[var(--wb-bg)]'
      }`}
    >
      <a
        href="#workbench-stage"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[var(--radius-sm)] focus:border focus:border-[var(--wb-line-strong)] focus:bg-[var(--wb-panel)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--wb-ink)] focus:shadow-[var(--shadow)]"
      >
        Skip to main view
      </a>

      <header
        className={`shrink-0 border-b px-3 py-1.5 sm:px-4 ${
          activeView === 'summary'
            ? 'border-[var(--card-line)] bg-[var(--card)] backdrop-blur-md'
            : 'border-[var(--wb-line)] bg-[var(--wb-panel)]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 sm:flex-nowrap">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Link
              to="/"
              aria-label="gitg home"
              translate="no"
              className="shrink-0 rounded-sm text-lg font-bold tracking-tight text-[var(--wb-ink)]"
            >
              git<span className="text-[var(--wb-accent)]">g</span>
            </Link>
            <Link
              to="/"
              className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
            >
              <span aria-hidden="true">←</span>&nbsp;New analysis
            </Link>
          </div>

          {activeView === 'graph' ? (
            <h1
              translate="no"
              className="order-last basis-full truncate text-body font-semibold tracking-[-0.015em] text-[var(--wb-ink)] sm:order-none sm:min-w-0 sm:flex-1 sm:basis-auto"
            >
              {view.repository.fullName}
            </h1>
          ) : (
            <span
              translate="no"
              className="hidden min-w-0 flex-1 truncate text-sm font-medium text-[var(--wb-muted)] sm:block"
            >
              {view.repository.fullName}
            </span>
          )}

          <div className="flex shrink-0 items-center gap-2">
            <nav
              aria-label="Workspace view"
              className="inline-flex items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] p-0.5"
            >
              <ViewLink
                view="summary"
                activeView={activeView}
                analysisId={view.id}
                label="Summary"
              />
              <ViewLink view="graph" activeView={activeView} analysisId={view.id} label="Graph" />
            </nav>
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex min-h-11 sm:min-h-9 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
            >
              {theme === 'dark' ? 'Light' : 'Dark'}
              <span className="sr-only"> theme</span>
            </button>
          </div>
        </div>
      </header>

      {activeView === 'graph' && graph !== null && (
        <GraphToolbar
          graph={graph}
          filter={filter}
          overlay={overlay}
          selectedNodeId={selectedNodeId}
          showCameraInline={!desktop}
          onFilterChange={onFilterChange}
          onOverlayChange={onOverlayChange}
          onSearchJump={onSearchJump}
          onZoomIn={() => cameraRef.current?.zoomIn()}
          onZoomOut={() => cameraRef.current?.zoomOut()}
          onFocusSelection={onFocusSelection}
          onFitView={() => cameraRef.current?.fitView()}
          onReset={onReset}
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
                {railContent}
              </section>
            </Panel>
          </Group>
        </div>
      ) : (
        <div id="workbench-stage" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-[200px] flex-1 overflow-hidden">{graphPane}</div>
          <section
            aria-label="Workspace sheet"
            data-sheet-detent={sheetDetent}
            className={`flex shrink-0 flex-col overflow-hidden rounded-t-[var(--radius-md)] border-t border-[var(--wb-line-strong)] bg-[var(--wb-panel)] pb-[env(safe-area-inset-bottom)] text-[var(--wb-ink)] shadow-[0_-12px_32px_-16px_rgba(0,0,0,0.28)] transition-[height] duration-[200ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${
              sheetDetent === 'expanded' ? 'h-[430px] max-h-[60dvh]' : 'h-[232px]'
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
                <span
                  translate="no"
                  className="truncate text-sm font-medium text-[var(--wb-muted)]"
                >
                  {selectedLabel ?? (focusLabel ? `Focused ${focusedIds.length}` : 'Ask & details')}
                </span>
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
              aria-label="Ask and node details"
              data-rail-scroller=""
              className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-py-3 p-3"
            >
              {railContent}
            </section>
          </section>
        </div>
      )}
    </main>
  );
}
