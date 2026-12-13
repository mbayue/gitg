import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import type { AnalysisView } from '@/api/contracts';
import type { GraphFocusRequest } from '@/modules/answer';
import { getAnalysisGraph } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { nodesByKey, parseGraphBody, resolveFocusGraph, useGraphUiStore } from '@/modules/graph';
import { SigmaGraph } from '@/modules/graph/sigma-graph';
import { SKY_LIFT_COMPLETE, useSkyLift } from '@/modules/sky';
import { AskRail } from './ask-rail';
import { SummaryPanel } from './summary-view';

/**
 * The completed-analysis workspace (walking skeleton): the live Sigma graph
 * beside the docked Ask rail on desktop (resizable split), stacked on
 * mobile, with the `[ Graph | Summary ]` switcher in the header. The active
 * view lives in the router search params, so a shared link restores it
 * without spending Ask quota. Toolbar, full inspector and camera flights
 * are downstream slices feeding the same store and resolver seams.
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
      search={{ view }}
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
      {graph !== null && <SigmaGraph graph={graph} />}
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
      {(selectedLabel !== null || focusLabel !== null) && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {selectedLabel !== null && (
            <span className="rounded-[var(--radius-sm)] bg-[var(--accent-soft)] px-3 py-1.5 text-sm">
              Selected: {selectedLabel}
            </span>
          )}
          {focusLabel !== null && (
            <span className="rounded-[var(--radius-sm)] bg-[var(--field)] px-3 py-1.5 text-sm">
              Focused {focusedIds.length}: {focusLabel}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              selectNode(null);
              clearFocus();
            }}
            className="inline-flex min-h-9 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-sm text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
          >
            Clear
          </button>
        </div>
      )}
      <AskRail view={view} graph={graph} onFocusGraph={onFocusGraph} />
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
