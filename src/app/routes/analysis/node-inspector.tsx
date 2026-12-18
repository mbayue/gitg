import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  Focus,
  Folder,
  Layers,
  LocateFixed,
  Package,
  Route,
  Waypoints,
  X,
} from 'lucide-react';
import { type MouseEventHandler, type ReactNode, useMemo, useState } from 'react';
import type { AnalysisDependency, AnalysisView, StoredGraphNode } from '@/api/contracts';
import { formatDependencyKind } from '@/modules/answer';
import {
  type BlastRadiusAnalysis,
  communityColor,
  dependentsFocus,
  focusCommunityAction,
  formatFileClassLabel,
  formatNodeKindLabel,
  type GraphScope,
  type InspectorConnection,
  type InspectorFocusResult,
  inspectNode,
  type NodeInspection,
  nodesByKey,
  type ParsedGraph,
  useGraphUiStore,
} from '@/modules/graph';
import { useThemeStore } from '@/modules/theme';

/**
 * The Node Inspector rail: instant deterministic facts for the selected node —
 * identity, package and community metadata, recorded metrics only, directional
 * incoming/outgoing connections, interactive blast-radius direct/transitive
 * inspection with selectable shortest chains and alternate paths, and one-tap
 * local actions. Every click resolves locally against the loaded `Graph`;
 * nothing here issues an Ask request.
 */

const MAX_DECLARED_DEPENDENCIES_SHOWN = 20;
const INITIAL_HOP_ROWS = 40;
const HOP_STEP_ROWS = 40;
const CONNECTION_INITIAL_ROWS = 5;
const CONNECTION_STEP_ROWS = 50;

function keyedDependencies(
  dependencies: readonly AnalysisDependency[],
): { readonly key: string; readonly dependency: AnalysisDependency }[] {
  const seen = new Map<string, number>();
  return dependencies.map((dependency) => {
    const base = [
      dependency.manifestPath,
      dependency.name,
      dependency.kind,
      dependency.versionSpec ?? '',
      dependency.reference ?? '',
    ].join('\u0000');
    const repeat = seen.get(base) ?? 0;
    seen.set(base, repeat + 1);
    return { key: repeat === 0 ? base : `${base}\u0000${repeat}`, dependency };
  });
}

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? 'root' : path.slice(0, idx);
}

const SECONDARY_ACTION_CLASS =
  'inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-1.5 rounded-[8px] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-2.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel-alt)] active:scale-[0.98] motion-reduce:active:scale-100';

function ConnectionList({
  heading,
  action,
  direction,
  connections,
  byKey,
  theme,
  onSelect,
  onHover,
}: {
  readonly heading: string;
  readonly action?: ReactNode;
  readonly direction: 'in' | 'out';
  readonly connections: readonly InspectorConnection[];
  readonly byKey: ReadonlyMap<string, StoredGraphNode>;
  readonly theme: 'light' | 'dark';
  readonly onSelect: (key: string) => void;
  readonly onHover: (key: string | null) => void;
}): ReactNode {
  const [visibleLimit, setVisibleLimit] = useState(CONNECTION_INITIAL_ROWS);
  const visible = connections.slice(0, visibleLimit);
  const remaining = connections.length - visible.length;
  return (
    <section className="mt-5">
      <div className="mb-2 flex items-center gap-1.5">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--wb-ink)]">
          {direction === 'in' ? (
            <ArrowDownLeft aria-hidden="true" className="size-4 text-[var(--wb-edge-in)]" />
          ) : (
            <ArrowUpRight aria-hidden="true" className="size-4 text-[var(--wb-edge-out)]" />
          )}
          <span>{heading}</span>
          <span className="rounded-[5px] bg-[var(--wb-surface)] px-1.5 py-0.5 text-sm font-medium text-[var(--wb-muted)] tabular-nums">
            {connections.length}
          </span>
        </h3>
        {action}
      </div>
      {connections.length === 0 ? (
        <p className="text-sm text-[var(--wb-muted)]">None recorded.</p>
      ) : (
        <ul className="divide-y divide-[var(--wb-line)] border-y border-[var(--wb-line)]">
          {visible.map((item) => {
            const targetNode = byKey.get(item.key);
            const dotColor = communityColor(targetNode?.attributes.community, theme);
            return (
              <li key={`${item.key}:${item.edgeType}`}>
                <button
                  type="button"
                  onClick={() => onSelect(item.key)}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'mouse') onHover(item.key);
                  }}
                  onPointerLeave={() => onHover(null)}
                  title={item.path || item.label}
                  className="flex min-h-11 sm:min-h-10 w-full items-center gap-2 px-1.5 py-1.5 text-left transition-[background-color] duration-[120ms] ease-[var(--ease)] hover:bg-[var(--wb-surface)]"
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: dotColor }}
                  />
                  <span className="min-w-0 flex-1" translate="no">
                    <span className="block truncate text-sm font-medium text-[var(--wb-ink)]">
                      {item.label}
                    </span>
                    {item.path.length > 0 && item.path !== item.label && (
                      <span className="block truncate text-sm text-[var(--wb-muted)]">
                        {parentDirOf(item.path)}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-sm text-[var(--wb-muted)]">
                    {item.edgeType === 'imports'
                      ? item.typeOnly
                        ? 'type-only'
                        : ''
                      : item.edgeType}
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-[var(--wb-muted)]"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {connections.length > CONNECTION_INITIAL_ROWS && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {remaining > 0 && (
            <button
              type="button"
              className="inline-flex min-h-11 sm:min-h-0 items-center py-1 text-sm font-medium text-[var(--wb-accent)]"
              onClick={() =>
                setVisibleLimit((limit) =>
                  Math.min(connections.length, limit + CONNECTION_STEP_ROWS),
                )
              }
            >
              Show {Math.min(CONNECTION_STEP_ROWS, remaining).toLocaleString()} more
            </button>
          )}
          {visibleLimit > CONNECTION_INITIAL_ROWS && (
            <button
              type="button"
              className="inline-flex min-h-11 sm:min-h-0 items-center py-1 text-sm font-medium text-[var(--wb-muted)] hover:text-[var(--wb-ink)]"
              onClick={() => setVisibleLimit(CONNECTION_INITIAL_ROWS)}
            >
              Show fewer
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function NodeInspector({
  graph,
  view,
  nodeId,
  scope,
  blastAnalysis,
  tracedTargetId,
  tracedChains,
  activePathIndex,
  onClose,
  onToggleScope,
  onTraceTarget,
  onSelectPathIndex,
  onSelectNode,
  onFlyToNode,
  onRevealInTree,
  onFocusNodes,
}: {
  readonly graph: ParsedGraph;
  readonly view: AnalysisView;
  readonly nodeId: string;
  readonly scope: GraphScope;
  readonly blastAnalysis: BlastRadiusAnalysis | null;
  readonly tracedTargetId: string | null;
  readonly tracedChains: readonly (readonly string[])[];
  readonly activePathIndex: number;
  readonly onClose: MouseEventHandler<HTMLButtonElement>;
  readonly onToggleScope: (mode: 'near' | 'impact') => void;
  readonly onTraceTarget: (targetId: string | null) => void;
  readonly onSelectPathIndex: (index: number) => void;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onFlyToNode: (nodeId: string) => void;
  readonly onRevealInTree?: () => void;
  readonly onFocusNodes?: (nodeIds: readonly string[]) => void;
}): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const setHovered = useGraphUiStore((state) => state.setHovered);
  const setFocus = useGraphUiStore((state) => state.setFocus);

  const [hopLimits, setHopLimits] = useState<ReadonlyMap<string, number>>(() => new Map());

  const byKey = useMemo(() => nodesByKey(graph.nodes), [graph]);

  const inspection: NodeInspection | null = useMemo(
    () => inspectNode(graph, view, nodeId),
    [graph, view, nodeId],
  );

  const communityAction = useMemo(
    () => (inspection === null ? null : focusCommunityAction(graph, inspection.key)),
    [graph, inspection],
  );

  if (inspection === null) return null;

  const tone = communityColor(inspection.community, theme);
  const affectedCount =
    blastAnalysis !== null
      ? Math.max(0, blastAnalysis.depths.size - blastAnalysis.seedIds.size)
      : 0;
  const activeChain =
    tracedChains.length > 0
      ? (tracedChains[Math.min(activePathIndex, tracedChains.length - 1)] ?? null)
      : null;

  const extraMetrics: readonly { readonly label: string; readonly value: number }[] = [
    ...(inspection.metrics === undefined
      ? []
      : [
          { label: 'Complexity', value: inspection.metrics.complexityScore },
          { label: 'Exports', value: inspection.metrics.exportCount },
        ]),
    ...(inspection.externalImports === undefined
      ? []
      : [{ label: 'External', value: inspection.externalImports }]),
    ...(inspection.unresolvedImports === undefined
      ? []
      : [{ label: 'Unresolved', value: inspection.unresolvedImports }]),
    ...(inspection.dependencyCount === undefined
      ? []
      : [{ label: 'Dependencies', value: inspection.dependencyCount }]),
    ...(inspection.prodDependencyCount === undefined
      ? []
      : [{ label: 'Production', value: inspection.prodDependencyCount }]),
    ...(inspection.devDependencyCount === undefined
      ? []
      : [{ label: 'Development', value: inspection.devDependencyCount }]),
  ];

  const nonContainsOut = inspection.outgoing.filter((link) => link.edgeType !== 'contains').length;
  const nonContainsIn = inspection.incoming.filter((link) => link.edgeType !== 'contains').length;

  const structuralLinks = [...inspection.incoming, ...inspection.outgoing].filter(
    (link) => link.edgeType === 'contains',
  );
  const shownDependencies = keyedDependencies(
    inspection.declaredDependencies.slice(0, MAX_DECLARED_DEPENDENCIES_SHOWN),
  );
  const hiddenDependencyCount = inspection.declaredDependencies.length - shownDependencies.length;

  const focusAction = (action: InspectorFocusResult | null): void => {
    if (action === null) return;
    if (scope !== 'all') onToggleScope(scope);
    setFocus(action.ids, action.label);
    onFocusNodes?.(action.ids);
  };

  const KindIcon =
    inspection.kind === 'package' ? Package : inspection.kind === 'folder' ? Folder : FileCode2;

  return (
    <section aria-label="Node inspector" className="@container wb-inspector py-4">
      {/* Identity Header */}
      <div className="flex items-start gap-3">
        <div
          className="grid size-10 shrink-0 place-items-center rounded-[10px] border"
          style={{
            color: tone,
            backgroundColor: `color-mix(in srgb, ${tone} 13%, transparent)`,
            borderColor: `color-mix(in srgb, ${tone} 28%, transparent)`,
          }}
        >
          <KindIcon aria-hidden="true" className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <h2
              translate="no"
              className="min-w-0 flex-1 text-body font-semibold tracking-[-0.02em] text-[var(--wb-ink)] [overflow-wrap:anywhere]"
            >
              {inspection.label}
            </h2>
            <div className="flex shrink-0 items-center gap-1">
              {inspection.kind === 'file' && onRevealInTree !== undefined && (
                <button
                  type="button"
                  title="Reveal in file tree"
                  aria-label="Reveal in file tree"
                  onClick={onRevealInTree}
                  className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-8 place-items-center rounded-[7px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)]"
                >
                  <LocateFixed aria-hidden="true" className="size-4" />
                </button>
              )}
              <button
                type="button"
                aria-label="Close inspector"
                title="Close inspector"
                onClick={onClose}
                className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-8 place-items-center rounded-[7px] text-[var(--wb-muted)] transition-[background-color,color] duration-[140ms] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)]"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
          </div>
          <code
            translate="no"
            className="mt-0.5 block font-mono text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere]"
          >
            {inspection.path || formatNodeKindLabel(inspection.kind)}
          </code>
        </div>
      </div>

      {/* Metadata strip */}
      <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--wb-muted)]">
        <span className="font-medium text-[var(--wb-ink)]">
          {formatNodeKindLabel(inspection.kind)}
        </span>
        {inspection.fileClass !== undefined && (
          <>
            <span aria-hidden="true">·</span>
            <span>{formatFileClassLabel(inspection.fileClass)}</span>
          </>
        )}
        {inspection.packages.map((pkg) => (
          <span key={pkg.manifestPath} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true">·</span>
            <span translate="no">Package: {pkg.name ?? pkg.manifestPath}</span>
          </span>
        ))}
        {inspection.community !== undefined && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true">·</span>
            <span>
              Community {inspection.community}
              {inspection.communityFileCount === undefined
                ? ''
                : ` (${inspection.communityFileCount})`}
            </span>
          </span>
        )}
      </p>

      {/* Primary metrics strip (only recorded numbers; never invented zeros) */}
      <div
        className={`wb-metrics my-5 grid ${inspection.metrics !== undefined ? 'grid-cols-4' : 'grid-cols-3'} gap-0 border-y border-[var(--wb-line)] py-2.5`}
      >
        {inspection.metrics !== undefined && (
          <div className="px-1.5 py-1">
            <div className="text-body font-semibold leading-tight text-[var(--wb-ink)] tabular-nums">
              {inspection.metrics.loc.toLocaleString()}
            </div>
            <div className="text-sm text-[var(--wb-muted)]">Lines</div>
          </div>
        )}
        <div className="px-1.5 py-1">
          <div className="text-body font-semibold leading-tight text-[var(--wb-ink)] tabular-nums">
            {(inspection.importsOut ?? nonContainsOut).toLocaleString()}
          </div>
          <div className="text-sm text-[var(--wb-muted)]">imports</div>
        </div>
        <div className="px-1.5 py-1">
          <div className="text-body font-semibold leading-tight text-[var(--wb-ink)] tabular-nums">
            {(inspection.importsIn ?? nonContainsIn).toLocaleString()}
          </div>
          <div className="text-sm text-[var(--wb-muted)]">importers</div>
        </div>
        <div className="px-1.5 py-1">
          <div className="text-body font-semibold leading-tight tabular-nums">
            {affectedCount.toLocaleString()}
          </div>
          <div className="text-sm text-[var(--wb-muted)]">affected</div>
        </div>
      </div>

      {scope !== 'impact' && (
        <button type="button" onClick={() => onToggleScope('impact')} className="wb-impact">
          <Route aria-hidden="true" className="size-4" /> Trace blast radius{' '}
          <ArrowRight aria-hidden="true" className="ml-auto size-4" />
        </button>
      )}
      {/* Secondary local focus actions */}
      {scope !== 'impact' && (
        <div className="wb-local-actions">
          {scope !== 'near' && (
            <button
              type="button"
              onClick={() => onToggleScope('near')}
              className={SECONDARY_ACTION_CLASS}
            >
              <Focus aria-hidden="true" className="size-3.5" />
              Neighbors
            </button>
          )}
          {communityAction !== null && (
            <button
              type="button"
              onClick={() => focusAction(communityAction)}
              className={SECONDARY_ACTION_CLASS}
            >
              <Layers aria-hidden="true" className="size-3.5" />
              Focus community
            </button>
          )}
        </div>
      )}

      {/* Blast Radius Mode: Direct + Transitive Inspection & Connection Chain */}
      {scope === 'impact' && blastAnalysis !== null ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => focusAction(dependentsFocus(graph, inspection.key))}
            className="mb-2 inline-flex min-h-11 sm:min-h-0 items-center text-sm text-[var(--wb-accent)]"
          >
            Who depends on this?
          </button>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[8px] border border-[var(--wb-line)] bg-[var(--wb-panel-alt)] px-3 py-2 text-sm text-[var(--wb-muted)]">
            <span>
              <strong className="font-semibold text-[var(--wb-ink)] tabular-nums">
                {blastAnalysis.directCount}
              </strong>{' '}
              direct
            </span>
            <span>
              <strong className="font-semibold text-[var(--wb-ink)] tabular-nums">
                {blastAnalysis.transitiveCount}
              </strong>{' '}
              indirect
            </span>
            <span>
              <strong className="font-semibold text-[var(--wb-ink)] tabular-nums">
                {blastAnalysis.maxDepth}
              </strong>{' '}
              {blastAnalysis.maxDepth === 1 ? 'hop' : 'hops'} max
            </span>
          </div>

          {inspection.kind === 'file' &&
            blastAnalysis.directCount > (inspection.importsIn ?? nonContainsIn) && (
              <p className="mt-2 text-sm text-[var(--wb-muted)]">
                Direct impact also includes files that import the containing folder or package.
              </p>
            )}

          {activeChain !== null && tracedTargetId !== null ? (
            <section
              aria-label="Dependency connection chain"
              className="mt-3 rounded-[10px] border border-[var(--wb-edge-trace-line)] bg-[var(--wb-panel-alt)] p-3"
            >
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--wb-edge-trace)]">
                  <Waypoints aria-hidden="true" className="size-4" />
                  <span>Connection chain</span>
                  <span className="rounded-[5px] bg-[var(--wb-surface)] px-1.5 py-0.5 text-sm font-medium text-[var(--wb-muted)] tabular-nums">
                    {activeChain.length - 1} {activeChain.length - 1 === 1 ? 'hop' : 'hops'}
                  </span>
                </h3>
                <div className="flex items-center gap-1">
                  {tracedChains.length > 1 && (
                    <fieldset
                      aria-label="Alternate shortest paths"
                      className="inline-flex items-center gap-0.5 rounded-[7px] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] p-0.5 text-sm"
                    >
                      <button
                        type="button"
                        aria-label="Previous path"
                        onClick={() =>
                          onSelectPathIndex(
                            (activePathIndex - 1 + tracedChains.length) % tracedChains.length,
                          )
                        }
                        className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-6 place-items-center rounded-[5px] text-[var(--wb-muted)] hover:bg-[var(--wb-panel)] hover:text-[var(--wb-ink)]"
                      >
                        <ChevronLeft aria-hidden="true" className="size-3.5" />
                      </button>
                      <span className="px-1 text-sm text-[var(--wb-ink)] tabular-nums">
                        {activePathIndex + 1}/{tracedChains.length}
                      </span>
                      <button
                        type="button"
                        aria-label="Next path"
                        onClick={() =>
                          onSelectPathIndex((activePathIndex + 1) % tracedChains.length)
                        }
                        className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-6 place-items-center rounded-[5px] text-[var(--wb-muted)] hover:bg-[var(--wb-panel)] hover:text-[var(--wb-ink)]"
                      >
                        <ChevronRight aria-hidden="true" className="size-3.5" />
                      </button>
                    </fieldset>
                  )}
                  <button
                    type="button"
                    aria-label="Clear chain trace"
                    title="Clear trace"
                    onClick={() => onTraceTarget(null)}
                    className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-7 place-items-center rounded-[6px] text-[var(--wb-muted)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-ink)]"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </div>
              </div>

              <ol className="flex flex-col">
                {activeChain.map((stepId, idx) => {
                  const stepNode = byKey.get(stepId);
                  if (stepNode === undefined) return null;
                  const isOrigin = idx === 0;
                  const isEnd = idx === activeChain.length - 1;
                  const stepColor = communityColor(stepNode.attributes.community, theme);
                  return (
                    <li key={stepId}>
                      {idx > 0 && (
                        <div className="flex items-center gap-2 py-0.5 pl-3.5">
                          <span
                            aria-hidden="true"
                            className="h-4 w-0.5 rounded-full bg-[var(--wb-edge-trace)] opacity-70"
                          />
                          <span className="text-sm text-[var(--wb-edge-in)]">imported by</span>
                        </div>
                      )}
                      <div
                        onPointerEnter={(event) => {
                          if (event.pointerType === 'mouse') setHovered(stepId);
                        }}
                        onPointerLeave={() => setHovered(null)}
                        className={`flex items-center gap-1.5 rounded-[8px] border p-1 transition-[background-color,border-color] duration-[120ms] ${
                          isEnd
                            ? 'border-[var(--wb-edge-trace-line)] bg-[var(--wb-edge-trace-soft)]'
                            : isOrigin
                              ? 'border-[var(--wb-accent)]/50 bg-[var(--wb-panel)]'
                              : 'border-[var(--wb-line)] bg-[var(--wb-panel)] hover:border-[var(--wb-line-strong)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onFlyToNode(stepId)}
                          title={`Center ${stepNode.attributes.path || stepNode.attributes.label} on graph`}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded-[6px] px-1.5 py-1 text-left"
                        >
                          <span
                            className={`grid size-5 shrink-0 place-items-center rounded-full text-sm font-bold tabular-nums ${
                              isOrigin
                                ? 'bg-[var(--wb-accent-soft)] text-[var(--wb-accent)]'
                                : 'bg-[var(--wb-edge-trace-soft)] text-[var(--wb-edge-trace)]'
                            }`}
                          >
                            {idx}
                          </span>
                          <span
                            aria-hidden="true"
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: stepColor }}
                          />
                          <span className="min-w-0 flex-1" translate="no">
                            <span className="block truncate text-sm font-medium text-[var(--wb-ink)]">
                              {stepNode.attributes.label}
                            </span>
                            <span className="block truncate text-sm text-[var(--wb-muted)]">
                              {parentDirOf(stepNode.attributes.path)}
                            </span>
                          </span>
                        </button>
                        {!isOrigin && (
                          <button
                            type="button"
                            title={`Inspect ${stepNode.attributes.label}`}
                            onClick={() => onSelectNode(stepId)}
                            className="inline-flex min-h-11 sm:min-h-0 sm:h-7 shrink-0 items-center rounded-[6px] bg-[var(--wb-accent-soft)] px-2 text-sm font-medium text-[var(--wb-accent)] transition-[opacity] hover:opacity-85"
                          >
                            Inspect
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : blastAnalysis.deepestNode !== null ? (
            <div className="mt-3 flex flex-col gap-2.5 rounded-[10px] border border-[var(--wb-line)] bg-[var(--wb-panel-alt)] p-3">
              <p className="text-sm text-[var(--wb-muted)]">
                Select any downstream file below or on the graph to trace its exact import chain.
              </p>
              <button
                type="button"
                onClick={() => onTraceTarget(blastAnalysis.deepestNode?.key ?? null)}
                className="flex min-h-11 sm:min-h-9 w-full items-center gap-2 rounded-[8px] border border-[var(--wb-edge-trace-line)] bg-[var(--wb-edge-trace-soft)] px-3 py-1.5 text-left text-sm font-medium text-[var(--wb-edge-trace)] transition-[opacity] hover:opacity-90"
              >
                <Waypoints aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate" translate="no">
                  Trace deepest ({blastAnalysis.deepestNode.attributes.label} ·{' '}
                  {blastAnalysis.depths.get(blastAnalysis.deepestNode.key)}{' '}
                  {blastAnalysis.depths.get(blastAnalysis.deepestNode.key) === 1 ? 'hop' : 'hops'})
                </span>
              </button>
            </div>
          ) : (
            <p className="mt-3 text-sm text-[var(--wb-muted)]">
              No other indexed files import <span translate="no">{inspection.label}</span>. It is a
              top-level entry or leaf module.
            </p>
          )}

          {/* Hop-grouped downstream lists */}
          {blastAnalysis.hopGroups.map(({ hop, nodes }) => {
            const hopKey = `${nodeId}:${hop}`;
            const hopLimit = hopLimits.get(hopKey) ?? INITIAL_HOP_ROWS;
            const displayed = nodes.slice(0, hopLimit);
            const hiddenCount = nodes.length - displayed.length;
            return (
              <section key={hop} className="mt-4">
                <h3 className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-[var(--wb-ink)]">
                  <span
                    aria-hidden="true"
                    className={`size-2 rounded-full ${
                      hop >= 2 ? 'bg-[var(--wb-edge-trace)]' : 'bg-[var(--wb-edge-in)]'
                    }`}
                  />
                  <span>{hop === 1 ? 'Direct · 1 hop' : `Indirect · ${hop} hops`}</span>
                  <span className="rounded-[5px] bg-[var(--wb-surface)] px-1.5 py-0.5 text-sm font-medium text-[var(--wb-muted)] tabular-nums">
                    {nodes.length}
                  </span>
                </h3>
                <ul className="divide-y divide-[var(--wb-line)] border-y border-[var(--wb-line)]">
                  {displayed.map((node) => {
                    const isTraced = tracedTargetId === node.key;
                    const dotColor = communityColor(node.attributes.community, theme);
                    return (
                      <li
                        key={node.key}
                        onPointerEnter={(event) => {
                          if (event.pointerType === 'mouse') setHovered(node.key);
                        }}
                        onPointerLeave={() => setHovered(null)}
                        className={`flex items-center transition-[background-color] duration-[120ms] ${
                          isTraced
                            ? 'bg-[var(--wb-edge-trace-soft)]'
                            : 'hover:bg-[var(--wb-surface)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onTraceTarget(isTraced ? null : node.key)}
                          title={`Trace how ${node.attributes.path || node.attributes.label} connects to ${inspection.label}`}
                          className="flex min-h-11 sm:min-h-10 min-w-0 flex-1 items-center gap-2 px-1.5 text-left text-sm"
                        >
                          <span
                            aria-hidden="true"
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: dotColor }}
                          />
                          <span
                            translate="no"
                            className="min-w-0 flex-1 truncate font-medium text-[var(--wb-ink)]"
                          >
                            {node.attributes.label}
                          </span>
                          <span
                            className={`shrink-0 text-sm ${
                              isTraced
                                ? 'font-semibold text-[var(--wb-edge-trace)]'
                                : 'text-[var(--wb-muted)]'
                            }`}
                          >
                            {isTraced ? 'Tracing' : 'Trace'}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Inspect ${node.attributes.label}`}
                          title={`Inspect ${node.attributes.label}`}
                          onClick={() => onSelectNode(node.key)}
                          className="grid min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:size-9 shrink-0 place-items-center rounded-[6px] text-[var(--wb-muted)] hover:bg-[var(--wb-panel-alt)] hover:text-[var(--wb-ink)]"
                        >
                          <ChevronRight aria-hidden="true" className="size-4" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {nodes.length > INITIAL_HOP_ROWS && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setHopLimits((prev) => {
                            const next = new Map(prev);
                            next.set(
                              hopKey,
                              Math.min(
                                nodes.length,
                                (prev.get(hopKey) ?? INITIAL_HOP_ROWS) + HOP_STEP_ROWS,
                              ),
                            );
                            return next;
                          })
                        }
                        className="inline-flex min-h-11 sm:min-h-0 items-center px-1.5 py-1 text-sm font-medium text-[var(--wb-accent)] hover:underline"
                      >
                        Show {Math.min(HOP_STEP_ROWS, hiddenCount).toLocaleString()} more
                      </button>
                    )}
                    {hopLimit > INITIAL_HOP_ROWS && (
                      <button
                        type="button"
                        onClick={() =>
                          setHopLimits((prev) => {
                            const next = new Map(prev);
                            next.delete(hopKey);
                            return next;
                          })
                        }
                        className="inline-flex min-h-11 sm:min-h-0 items-center px-1.5 py-1 text-sm font-medium text-[var(--wb-muted)] hover:text-[var(--wb-ink)]"
                      >
                        Show fewer
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <>
          <ConnectionList
            action={
              <button
                type="button"
                title="Highlight direct dependents on the graph"
                className="ml-auto inline-flex min-h-11 sm:min-h-0 items-center font-medium text-[var(--wb-accent)] hover:underline"
                onClick={() => focusAction(dependentsFocus(graph, inspection.key))}
              >
                Who depends on this?
              </button>
            }
            key={`${inspection.key}-in`}
            heading="Imported by"
            direction="in"
            connections={inspection.incoming.filter((link) => link.edgeType !== 'contains')}
            byKey={byKey}
            theme={theme}
            onSelect={onSelectNode}
            onHover={setHovered}
          />
          <ConnectionList
            key={`${inspection.key}-out`}
            heading="Imports"
            direction="out"
            connections={inspection.outgoing.filter((link) => link.edgeType !== 'contains')}
            byKey={byKey}
            theme={theme}
            onSelect={onSelectNode}
            onHover={setHovered}
          />
        </>
      )}

      {structuralLinks.length > 0 && (
        <ConnectionList
          key={`${inspection.key}-struct`}
          heading="Structure"
          direction="out"
          connections={structuralLinks}
          byKey={byKey}
          theme={theme}
          onSelect={onSelectNode}
          onHover={setHovered}
        />
      )}
      {/* Recorded additional metrics */}
      {extraMetrics.length > 0 && (
        <dl className="mt-5 grid grid-cols-3 gap-px overflow-hidden rounded-[var(--radius-sm)] border border-[var(--wb-line)] bg-[var(--wb-line)]">
          {extraMetrics.map((metric) => (
            <div key={metric.label} className="bg-[var(--wb-panel)] px-2.5 py-2">
              <dt className="text-sm text-[var(--wb-muted)]">{metric.label}</dt>
              <dd className="text-body font-semibold text-[var(--wb-ink)] tabular-nums">
                {metric.value.toLocaleString()}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {/* Declared package dependencies */}
      {shownDependencies.length > 0 && (
        <section className="mt-5">
          <h3 className="mb-1.5 text-sm font-semibold text-[var(--wb-muted)]">
            Declared dependencies ({inspection.declaredDependencies.length})
          </h3>
          <ul className="divide-y divide-[var(--wb-line)] border-y border-[var(--wb-line)] text-sm text-[var(--wb-ink)]">
            {shownDependencies.map(({ key, dependency }) => (
              <li key={key} translate="no" className="py-1.5 [overflow-wrap:anywhere]">
                {dependency.name}
                {dependency.versionSpec !== undefined ? ` ${dependency.versionSpec}` : ''}
                <span className="text-[var(--wb-muted)]">
                  {' '}
                  · {formatDependencyKind(dependency.kind)}
                </span>
              </li>
            ))}
          </ul>
          {hiddenDependencyCount > 0 && (
            <p className="mt-1.5 text-sm text-[var(--wb-muted)]">+{hiddenDependencyCount} more</p>
          )}
        </section>
      )}
    </section>
  );
}
