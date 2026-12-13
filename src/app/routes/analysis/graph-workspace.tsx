import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import type { AnalysisView } from '@/api/contracts';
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
  serializeFileClassesParam,
  serializeNodeKindsParam,
  useGraphUiStore,
} from '@/modules/graph';
import { type GraphCameraHandle, SigmaGraph } from '@/modules/graph/sigma-graph';
import { SKY_LIFT_COMPLETE, useSkyLift } from '@/modules/sky';
import { AskRail } from './ask-rail';
import { GraphToolbar } from './graph-toolbar';
import { NodeInspector } from './node-inspector';
import { SummaryPanel } from './summary-view';

/**
 * The completed-analysis workspace: the slim graph toolbar above the live
 * Sigma graph beside the docked Node Inspector and Ask rail on desktop
 * (resizable split), stacked on mobile, with the `[ Graph | Summary ]`
 * switcher in the header. Deterministic state (`view`, `node`, filters,
 * `Overlay` modes) lives in the router search params, so a shared link
 * restores it without spending Ask quota; a `Question` never enters the URL.
 */

export type WorkspaceView = 'graph' | 'summary';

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
          ? 'inline-flex h-9 items-center rounded-full bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-ink)]'
          : 'inline-flex h-9 items-center rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-4 text-sm font-medium text-[var(--fg)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]'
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
  useSkyLift(SKY_LIFT_COMPLETE);
  const desktop = useDesktopLayout();
  const epoch = useCredentialStore((state) => state.epoch);
  const selectedNodeId = useGraphUiStore((state) => state.selectedNodeId);
  const focusLabel = useGraphUiStore((state) => state.focusLabel);
  const focusedIds = useGraphUiStore((state) => state.focusedIds);
  const selectNode = useGraphUiStore((state) => state.selectNode);
  const clearFocus = useGraphUiStore((state) => state.clearFocus);
  const setFocus = useGraphUiStore((state) => state.setFocus);
  const resetGraph = useGraphUiStore((state) => state.reset);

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
        search: (prev) => ({ ...prev, ...patch }),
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
    appliedNodeRef.current = urlNodeParam === undefined ? null : `${view.id}:${urlNodeParam}`;
    pendingHydrateRef.current = null;
    resetGraph();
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
    return () => resetGraph();
  }, [resetGraph, view.id]);

  // Escape returns to the full overview (story 15).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      selectNode(null);
      clearFocus();
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [selectNode, clearFocus]);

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

  // Hydrate the shared-link selection once the graph arrives. Declared before
  // the store→URL sync below: it records the pending key synchronously so the
  // sync effect (same commit, stale closure) cannot clear the incoming node.
  useEffect(() => {
    if (graph === null || urlNodeParam === undefined) return;
    const key = `${view.id}:${urlNodeParam}`;
    if (appliedNodeRef.current === key) return;
    appliedNodeRef.current = key;
    if (byKey.has(urlNodeParam) && selectedNodeId !== urlNodeParam) {
      pendingHydrateRef.current = key;
      selectNode(urlNodeParam);
    }
  }, [graph, urlNodeParam, view.id, byKey, selectedNodeId, selectNode]);

  // Selection is the one store field mirrored into the URL (replace, so the
  // back button never replays every click). Runs only once the graph loaded.
  useEffect(() => {
    if (graph === null) return;
    const urlNode = urlNodeParam ?? null;
    if (selectedNodeId === urlNode) {
      pendingHydrateRef.current = null;
      return;
    }
    if (
      selectedNodeId === null &&
      urlNode !== null &&
      pendingHydrateRef.current === `${view.id}:${urlNode}`
    ) {
      return;
    }
    updateSearch({ node: selectedNodeId ?? undefined });
  }, [graph, selectedNodeId, urlNodeParam, view.id, updateSearch]);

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

  const selectedLabel =
    selectedNodeId === null
      ? null
      : (byKey.get(selectedNodeId)?.attributes.label ?? selectedNodeId);

  const graphPane = (
    <section
      aria-label="Repository graph"
      className="relative h-full min-h-[380px] overflow-hidden rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card)]"
    >
      {graphQuery.isPending && <p className="p-6 text-[var(--card-muted)]">Loading graph…</p>}
      {graphQuery.isError && graphQuery.data === undefined && (
        <div className="p-6">
          <p className="text-[var(--danger)]">The graph could not be loaded.</p>
          <button
            type="button"
            onClick={() => void graphQuery.refetch()}
            className="mt-3 inline-flex min-h-11 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-4 text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
          >
            Try again
          </button>
        </div>
      )}
      {graph !== null && (
        <SigmaGraph graph={graph} filter={filter} overlay={overlay} ref={cameraRef} />
      )}
      <div aria-live="polite" className="sr-only">
        {selectedLabel !== null ? `Selected ${selectedLabel}` : ''}
        {focusLabel !== null ? `Focused ${focusedIds.length} nodes: ${focusLabel}` : ''}
      </div>
    </section>
  );

  const railPane = (
    <section
      aria-label="Ask and node details"
      className="flex h-full min-h-0 flex-col rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card)] p-4 text-[var(--card-ink)]"
    >
      {selectedNodeId !== null && graph !== null && (
        <div className="mb-3 max-h-[50vh] shrink-0 overflow-y-auto pr-1 lg:max-h-[48%] lg:scroll-pt-4">
          <NodeInspector graph={graph} view={view} nodeId={selectedNodeId} />
        </div>
      )}
      {focusLabel !== null && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="rounded-[var(--radius-sm)] bg-[var(--field)] px-3 py-1.5 text-sm">
            Focused {focusedIds.length}: {focusLabel}
          </span>
          <button
            type="button"
            onClick={() => clearFocus()}
            className="inline-flex min-h-9 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-sm text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
          >
            Clear focus
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <AskRail view={view} graph={graph} onFocusGraph={onFocusGraph} />
      </div>
    </section>
  );

  return (
    <main aria-label="Graph workspace" className="relative z-10 px-4 pt-20 pb-10 sm:px-6">
      <div className="mx-auto w-full max-w-[1600px]">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex h-9 items-center rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-3.5 text-sm text-[var(--fg)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
          >
            <span aria-hidden="true">←</span>&nbsp;New analysis
          </Link>
          <h1 className="order-last basis-full min-w-0 truncate text-display font-semibold tracking-[-0.02em] text-[var(--fg)] sm:order-none sm:basis-auto sm:flex-1">
            {view.repository.fullName}
          </h1>
          <nav aria-label="Workspace view" className="flex gap-2">
            <ViewLink view="graph" activeView={activeView} analysisId={view.id} label="Graph" />
            <ViewLink view="summary" activeView={activeView} analysisId={view.id} label="Summary" />
          </nav>
        </div>

        {activeView === 'graph' && graph !== null && (
          <GraphToolbar
            graph={graph}
            filter={filter}
            overlay={overlay}
            selectedNodeId={selectedNodeId}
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
          <section
            aria-label="Analysis summary"
            className="mx-auto w-full max-w-[1100px] lg:h-[calc(100dvh-180px)] lg:overflow-y-auto lg:pr-1"
          >
            <SummaryPanel view={view} />
          </section>
        ) : desktop ? (
          <Group orientation="horizontal" className="h-[calc(100dvh-180px)] min-h-[420px]">
            <Panel defaultSize={65} minSize={30}>
              {graphPane}
            </Panel>
            <Separator className="mx-1.5 w-1.5 shrink-0 cursor-col-resize rounded-full bg-transparent transition-[background-color] duration-[140ms] hover:bg-[var(--accent)]" />
            <Panel defaultSize={35} minSize={22}>
              {railPane}
            </Panel>
          </Group>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="h-[55vh] min-h-[360px]">{graphPane}</div>
            <div className="min-h-[320px]">{railPane}</div>
          </div>
        )}
      </div>
    </main>
  );
}
