import { ArrowRight, ChevronRight, Waypoints } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { formatDiagnosticTitle } from '@/modules/answer';
import { useCredentialStore } from '@/modules/credential';
import { communityColor, type GraphInsights, type ParsedGraph } from '@/modules/graph';
import { CountUp, MotionTableBody, MotionTableRow } from '@/modules/motion';
import { createSkyEngine, SKY_LIFT_COMPLETE, type SkyEngine } from '@/modules/sky';
import {
  formatCompletedAt,
  type SummaryDiagnosticRow,
  type SummaryPackageRow,
  summaryView,
  wasWatched,
} from '@/modules/summary';
import { useThemeStore } from '@/modules/theme';

/**
 * The summary view of a completed analysis: stored analysis stats, packages
 * and diagnostics, enriched with real graph hotspots (Key modules, Files by
 * area, Featured dependency chain) that link straight into the Sigma graph.
 */

export interface SummaryNavigationHandlers {
  readonly onOpenNode?: (nodeId: string, options?: { readonly scope?: 'all' | 'impact' }) => void;
  readonly onOpenCommunity?: (community: number, hubNodeId: string) => void;
  readonly onOpenChain?: (originId: string, targetId: string) => void;
}

/** One still frame of the landing sky. The report scrolls without a second animation loop. */
export function SummarySky(): ReactNode {
  const ref = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<SkyEngine | null>(null);
  const theme = useThemeStore((state) => state.theme);

  useEffect(() => {
    const canvas = ref.current;
    if (canvas === null) return undefined;
    const engine = createSkyEngine({
      canvas,
      theme: useThemeStore.getState().theme,
      viewport: { width: canvas.clientWidth, height: canvas.clientHeight },
      lift: SKY_LIFT_COMPLETE,
      reducedMotion: true,
      now: () => 0,
    });
    engineRef.current = engine;
    let started = false;
    if (canvas.clientWidth > 0 && canvas.clientHeight > 0) {
      started = true;
      engine.start();
    }
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(([entry]) => {
            if (!entry) return;
            const { width, height } = entry.contentRect;
            if (width <= 0 || height <= 0) return;
            if (!started) {
              started = true;
              engine.resize({ width, height });
              engine.start();
              return;
            }
            engine.resize({ width, height });
          })
        : null;
    observer?.observe(canvas);
    return () => {
      observer?.disconnect();
      engine.stop();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setTheme(theme);
  }, [theme]);

  return <canvas ref={ref} tabIndex={-1} aria-hidden="true" className="wb-sky" />;
}

export function SummaryPanel({
  view,
  graph,
  graphPending,
  insights,
  onOpenNode,
  onOpenCommunity,
  onOpenChain,
}: {
  readonly view: AnalysisView;
  readonly graph: ParsedGraph | null;
  readonly graphPending: boolean;
  readonly insights: GraphInsights | null;
} & SummaryNavigationHandlers): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const hasToken = useCredentialStore((state) => state.hasToken);
  const [hubMode, setHubMode] = useState<'connected' | 'blast'>('connected');
  const pageLoadedAt = useRef(
    typeof performance === 'undefined' ? Date.now() : performance.timeOrigin,
  ).current;
  const model = summaryView(view, { pageLoadedAt, watched: wasWatched(view.id) });
  const completed = formatCompletedAt(model.completedAt);

  // Build quick path -> nodeId map so diagnostic paths & packages link directly into Graph.
  const nodeIdByPath = useMemo(() => {
    const map = new Map<string, string>();
    if (graph === null) return map;
    for (const node of graph.nodes) {
      if (node.attributes.path.length > 0 && !map.has(node.attributes.path)) {
        map.set(node.attributes.path, node.key);
      }
    }
    return map;
  }, [graph]);

  const hubList =
    insights === null
      ? []
      : hubMode === 'connected'
        ? insights.mostConnected
        : insights.largestBlastRadius;

  return (
    <div className="wb-summary space-y-5 pb-6">
      <header className="wb-title">
        <h1 translate="no" className="text-balance [overflow-wrap:anywhere]">
          {model.repository}
        </h1>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm">
          <span translate="no" className="font-mono [overflow-wrap:anywhere]">
            {model.revision} @ {model.shortSha}
          </span>
          <CopyLink />
        </div>
      </header>
      <section
        aria-label="Repository metrics"
        className="rounded-[var(--radius-md)] border border-[var(--wb-line)] bg-[var(--wb-panel)] p-5 text-[var(--wb-ink)] sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-sm text-[var(--wb-muted)]">
          <h2 className="font-semibold text-[var(--wb-ink)]">Overview</h2>
          {model.alreadySaved && <span className="sm:ml-auto">Saved result</span>}
          {completed !== null && <span className="max-sm:basis-full">Completed {completed}</span>}
        </div>

        {model.truncated && (
          <div className="mt-4 rounded-[var(--radius-sm)] bg-[var(--warn-soft)] px-3.5 py-2.5 text-sm text-[var(--warn)]">
            This repository is large, so some analysis limits were reached and these counts may be
            incomplete.
          </div>
        )}

        {hasToken && (
          <p className="mt-3 text-sm text-[var(--wb-muted)]">
            Ask gitg is public-only, so it is hidden while a GitHub token is in use.
          </p>
        )}

        <dl className="wb-stats">
          <Stat label="Files indexed" value={model.counts.files} />
          <Stat label="Packages" value={model.counts.packages} />
          <Stat label="Package dependencies" value={model.counts.dependencies} />
          <Stat label="Diagnostics" value={model.counts.diagnostics} />
          {(graphPending || insights !== null) && (
            <>
              <Stat
                label="Local imports"
                value={insights?.totalImports ?? null}
                pending={graphPending}
              />
              <Stat
                label="Largest blast radius"
                pending={graphPending}
                value={insights?.maxBlastRadius ?? null}
              />
            </>
          )}
        </dl>
        {graphPending && (
          <p role="status" className="mt-3 text-sm text-[var(--wb-muted)]">
            Loading dependencies and file rankings…
          </p>
        )}
        {insights !== null && insights.candidatesChecked < insights.totalFiles && (
          <p className="mt-3 text-sm text-[var(--wb-muted)]">
            Blast radius sampled from {insights.candidatesChecked} of{' '}
            {insights.totalFiles.toLocaleString()} files.
          </p>
        )}
      </section>

      {graphPending && (
        <div
          aria-hidden="true"
          className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]"
        >
          {['Key files', 'Communities'].map((label) => (
            <section
              key={label}
              className="rounded-[var(--radius-md)] border border-[var(--wb-line)] p-5"
            >
              <div className="mb-3 flex min-h-[38px] items-center">
                <h2 className="text-body font-semibold">{label}</h2>
              </div>
              {[72, 45, 56, 68, 42, 51].map((width) => (
                <div
                  key={width}
                  className="flex h-14 items-center border-t border-[var(--wb-line)]"
                >
                  <div
                    style={{ width: `${width}%` }}
                    className="h-2.5 rounded-full bg-[var(--field)]"
                  />
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
      {insights !== null && (insights.mostConnected.length > 0 || insights.areas.length > 0) && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-md)] border border-[var(--wb-line)] bg-[var(--wb-panel)] p-5 text-[var(--wb-ink)]">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-body font-semibold tracking-[-0.02em]">Key files</h2>
              <fieldset
                aria-label="File ranking metric"
                className="inline-flex gap-0.5 rounded-[8px] border border-[var(--wb-line)] bg-[var(--wb-bg)] p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={hubMode === 'connected'}
                  onClick={() => setHubMode('connected')}
                  className={`min-h-11 sm:min-h-0 sm:h-8 rounded-[6px] px-2.5 text-sm font-medium transition-[background-color,color] duration-[140ms] ${
                    hubMode === 'connected'
                      ? 'bg-[var(--wb-surface)] text-[var(--wb-ink)]'
                      : 'text-[var(--wb-muted)] hover:text-[var(--wb-ink)]'
                  }`}
                >
                  Connected
                </button>
                <button
                  type="button"
                  aria-pressed={hubMode === 'blast'}
                  onClick={() => setHubMode('blast')}
                  className={`min-h-11 sm:min-h-0 sm:h-8 rounded-[6px] px-2.5 text-sm font-medium transition-[background-color,color] duration-[140ms] ${
                    hubMode === 'blast'
                      ? 'bg-[var(--wb-surface)] text-[var(--wb-ink)]'
                      : 'text-[var(--wb-muted)] hover:text-[var(--wb-ink)]'
                  }`}
                >
                  Blast radius
                </button>
              </fieldset>
            </div>
            {hubList.length === 0 ? (
              <p className="text-sm text-[var(--wb-muted)]">
                No {hubMode === 'blast' ? 'affected' : 'connected'} files recorded for this metric.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--wb-line)] border-y border-[var(--wb-line)]">
                {hubList.map((item) => {
                  const dotColor = communityColor(item.community, theme);
                  return (
                    <li key={item.nodeId}>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenNode?.(item.nodeId, {
                            scope: hubMode === 'blast' ? 'impact' : 'all',
                          })
                        }
                        title={item.path}
                        className="flex min-h-11 w-full items-center gap-2.5 px-1.5 py-1.5 text-left transition-[background-color] duration-[120ms] hover:bg-[var(--wb-surface)]"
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
                          <span className="block truncate text-sm text-[var(--wb-muted)]">
                            {item.path}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm text-[var(--wb-muted)] tabular-nums">
                          {hubMode === 'connected'
                            ? `${item.degree} links`
                            : `${item.blastCount} affected`}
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
          </section>

          <section className="rounded-[var(--radius-md)] border border-[var(--wb-line)] bg-[var(--wb-panel)] p-5 text-[var(--wb-ink)]">
            <div className="mb-3 flex min-h-[38px] flex-wrap items-center justify-between gap-2">
              <h2 className="text-body font-semibold tracking-[-0.02em]">Communities</h2>
              <span className="text-sm text-[var(--wb-muted)]">Select to isolate</span>
            </div>
            {insights.areas.length === 0 ? (
              <p className="text-sm text-[var(--wb-muted)]">
                No communities recorded for this repository.
              </p>
            ) : (
              <div className="space-y-1.5">
                {insights.areas.slice(0, 8).map((area) => {
                  const color = communityColor(area.community, theme);
                  return (
                    <button
                      key={area.community}
                      type="button"
                      onClick={() => onOpenCommunity?.(area.community, area.hubNodeId)}
                      className="flex w-full flex-col gap-1.5 rounded-[9px] px-2.5 py-2 text-left transition-[background-color] duration-[120ms] hover:bg-[var(--wb-surface)]"
                    >
                      <span className="flex w-full items-center justify-between gap-2 text-sm">
                        <span className="inline-flex min-w-0 items-center gap-2 text-[var(--wb-ink)]">
                          <span
                            aria-hidden="true"
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: color }}
                          />
                          <span translate="no" className="truncate font-medium">
                            {area.label}
                          </span>
                        </span>
                        <strong className="shrink-0 font-semibold text-[var(--wb-ink)] tabular-nums">
                          {area.fileCount.toLocaleString()}
                        </strong>
                      </span>
                      <span className="block h-1.5 w-full overflow-hidden rounded-full bg-[var(--wb-surface)]">
                        <span
                          className="block h-full rounded-full"
                          style={{
                            backgroundColor: color,
                            width: `${Math.max(4, Math.min(100, area.sharePct))}%`,
                          }}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Deepest Transitive Chain Spotlight */}
      {insights?.longestChain !== null && insights?.longestChain !== undefined && (
        <section className="rounded-[var(--radius-md)] border border-[var(--wb-line)] bg-[var(--wb-panel)] p-5 text-[var(--wb-ink)]">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-body font-semibold tracking-[-0.02em]">Longest import chain</h2>
              <p className="mt-1 text-sm text-[var(--wb-muted)]">
                Changes in{' '}
                <code translate="no" className="font-mono text-[var(--wb-ink)]">
                  {insights.longestChain.origin.attributes.label}
                </code>{' '}
                ripple across{' '}
                <strong className="font-semibold text-[var(--wb-ink)]">
                  {insights.longestChain.depth} hops
                </strong>{' '}
                to{' '}
                <code translate="no" className="font-mono text-[var(--wb-ink)]">
                  {insights.longestChain.target.attributes.label}
                </code>
                {insights.candidatesChecked < insights.totalFiles
                  ? ` (checked across ${insights.candidatesChecked} top files).`
                  : '.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onOpenChain?.(
                  insights.longestChain?.origin.key ?? '',
                  insights.longestChain?.target.key ?? '',
                )
              }
              className="inline-flex min-h-11 sm:min-h-0 sm:h-10 shrink-0 items-center gap-2 rounded-[9px] border border-[var(--wb-edge-trace-line)] bg-[var(--wb-edge-trace-soft)] px-3.5 text-sm font-medium text-[var(--wb-edge-trace)] transition-[opacity] hover:opacity-90"
            >
              <Waypoints aria-hidden="true" className="size-4" />
              <span>Trace in graph</span>
              <ArrowRight aria-hidden="true" className="size-4" />
            </button>
          </div>
          <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
            {(insights.longestChain.chain.length > 8
              ? [
                  ...insights.longestChain.chain
                    .slice(0, 4)
                    .map((step) => ({ kind: 'step' as const, step })),
                  { kind: 'ellipsis' as const, count: insights.longestChain.chain.length - 8 },
                  ...insights.longestChain.chain
                    .slice(-4)
                    .map((step) => ({ kind: 'step' as const, step })),
                ]
              : insights.longestChain.chain.map((step) => ({ kind: 'step' as const, step }))
            ).map((item, index) =>
              item.kind === 'ellipsis' ? (
                <div key="chain-ellipsis" className="inline-flex items-center gap-1.5">
                  <ChevronRight
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-[var(--wb-edge-trace)]"
                  />
                  <span className="px-1.5 text-sm text-[var(--wb-muted)]">
                    … {item.count.toLocaleString()} more …
                  </span>
                </div>
              ) : (
                <div key={item.step.key} className="inline-flex items-center gap-1.5">
                  {index > 0 && (
                    <ChevronRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-[var(--wb-edge-trace)]"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenNode?.(item.step.key)}
                    title={item.step.attributes.path}
                    className="inline-flex min-h-11 sm:min-h-0 items-center gap-1.5 rounded-[7px] border border-[var(--wb-line-strong)] bg-[var(--wb-panel-alt)] px-2.5 py-1 text-sm text-[var(--wb-ink)] transition-[border-color] hover:border-[var(--wb-accent)]"
                  >
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{
                        backgroundColor: communityColor(item.step.attributes.community, theme),
                      }}
                    />
                    <span translate="no">{item.step.attributes.label}</span>
                  </button>
                </div>
              ),
            )}
          </div>
        </section>
      )}

      {/* Stored Packages & Diagnostics */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section className="rounded-[var(--radius-md)] border border-[var(--wb-line)] bg-[var(--wb-panel)] p-5 text-[var(--wb-ink)]">
          <PackagesTable
            rows={model.packages}
            nodeIdByPath={nodeIdByPath}
            onOpenNode={onOpenNode}
          />
        </section>
        <section className="rounded-[var(--radius-md)] border border-[var(--wb-line)] bg-[var(--wb-panel)] p-5 text-[var(--wb-ink)]">
          <DiagnosticsList
            rows={model.diagnostics}
            nodeIdByPath={nodeIdByPath}
            onOpenNode={onOpenNode}
          />
        </section>
      </div>
    </div>
  );
}

function CopyLink(): ReactNode {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 1_500);
    return () => clearTimeout(timer);
  }, [state]);

  async function onCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setState('copied');
    } catch {
      setState('failed');
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void onCopy()}
        className="inline-flex min-h-11 sm:min-h-10 items-center rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-4 font-medium text-[var(--fg)] transition-colors hover:bg-[var(--pill-hover)]"
      >
        {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Copy unavailable' : 'Copy link'}
      </button>
      <span aria-live="polite" className="sr-only">
        {state === 'copied'
          ? 'Link copied to the clipboard'
          : state === 'failed'
            ? 'Copying is unavailable in this browser'
            : ''}
      </span>
    </>
  );
}

function Stat({
  label,
  value,
  pending = false,
}: {
  readonly pending?: boolean;
  readonly label: string;
  readonly value: number | null;
}): ReactNode {
  return (
    <div className="rounded-[10px] border border-[var(--wb-line)] bg-[var(--wb-panel-alt)] px-3.5 py-3">
      <dt className="text-sm text-[var(--wb-muted)]">{label}</dt>
      <dd className="mt-0.5 text-display font-semibold leading-tight tracking-[-0.02em] text-[var(--wb-ink)]">
        {value === null ? (
          <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">{pending ? 'Loading…' : 'Not recorded'}</span>
          </>
        ) : (
          <CountUp value={value} />
        )}
      </dd>
    </div>
  );
}

const MAX_ANIMATED_ROWS = 50;

function PlainBody({ children }: { readonly children: ReactNode }): ReactNode {
  return <tbody>{children}</tbody>;
}

function PlainRow({ children }: { readonly children: ReactNode }): ReactNode {
  return <tr>{children}</tr>;
}

function PackagesTable({
  rows,
  nodeIdByPath,
  onOpenNode,
}: {
  readonly rows: readonly SummaryPackageRow[];
  readonly nodeIdByPath: ReadonlyMap<string, string>;
  readonly onOpenNode?: (nodeId: string) => void;
}): ReactNode {
  const animated = rows.length <= MAX_ANIMATED_ROWS;
  const Body = animated ? MotionTableBody : PlainBody;
  const Row = animated ? MotionTableRow : PlainRow;
  const pathCell = 'hidden sm:table-cell';
  return (
    <div>
      <h2 className="mb-1 text-body font-semibold tracking-[-0.02em]">Packages</h2>
      <p className="mb-3 text-sm text-[var(--wb-muted)]">
        Workspace packages found in the repository, their ecosystem, and declared dependency counts.
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--wb-muted)]">
          No workspace packages were found. The repository is a single package or has no manifests.
        </p>
      ) : (
        <section
          aria-label={`${rows.length.toLocaleString()} packages`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
          tabIndex={0}
          className="wb-scroll max-h-[26rem] overflow-auto overscroll-contain"
        >
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-[var(--wb-panel)]">
              <tr className="text-sm text-[var(--wb-muted)]">
                <th scope="col" className="border-b border-[var(--wb-line)] py-2 pr-3 font-medium">
                  Name
                </th>
                <th
                  scope="col"
                  className={`${pathCell} border-b border-[var(--wb-line)] py-2 pr-3 font-medium`}
                >
                  Path
                </th>
                <th scope="col" className="border-b border-[var(--wb-line)] py-2 pr-3 font-medium">
                  Ecosystem
                </th>
                <th
                  scope="col"
                  className="border-b border-[var(--wb-line)] py-2 pr-4 text-right font-medium"
                >
                  Deps
                </th>
              </tr>
            </thead>
            <Body>
              {rows.map((row) => {
                const matchedNodeId =
                  row.path === 'Repository root' ? undefined : nodeIdByPath.get(row.path);
                return (
                  <Row key={`${row.path}\u0000${row.ecosystem}\u0000${row.name}`}>
                    <td className="border-b border-[var(--wb-line)] py-2.5 pr-3 font-semibold [overflow-wrap:anywhere]">
                      {matchedNodeId !== undefined && onOpenNode !== undefined ? (
                        <button
                          type="button"
                          onClick={() => onOpenNode(matchedNodeId)}
                          className="inline-flex min-h-11 sm:min-h-0 items-center text-left text-[var(--wb-accent)] hover:underline"
                        >
                          <span>{row.name}</span>
                        </button>
                      ) : (
                        <span>{row.name}</span>
                      )}
                      <span className="mt-0.5 block font-normal text-sm text-[var(--wb-muted)] sm:hidden">
                        {row.path}
                      </span>
                    </td>
                    <td
                      className={`${pathCell} border-b border-[var(--wb-line)] py-2.5 pr-3 text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere]`}
                    >
                      {row.path}
                    </td>
                    <td className="border-b border-[var(--wb-line)] py-2.5 pr-3 text-sm text-[var(--wb-muted)]">
                      {row.ecosystem}
                    </td>
                    <td className="border-b border-[var(--wb-line)] py-2.5 pr-4 text-right text-sm tabular-nums">
                      {row.dependencies.toLocaleString()}
                    </td>
                  </Row>
                );
              })}
            </Body>
          </table>
        </section>
      )}
    </div>
  );
}

function DiagnosticsList({
  rows,
  nodeIdByPath,
  onOpenNode,
}: {
  readonly rows: readonly SummaryDiagnosticRow[];
  readonly nodeIdByPath: ReadonlyMap<string, string>;
  readonly onOpenNode?: (nodeId: string) => void;
}): ReactNode {
  return (
    <div>
      <h2 className="mb-1 text-body font-semibold tracking-[-0.02em]">Diagnostics</h2>
      <p className="mb-3 text-sm text-[var(--wb-muted)]">
        Issues found while analyzing this repository. Some results may be incomplete.
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--wb-muted)]">No analysis issues were reported.</p>
      ) : (
        <ul
          aria-label={`${rows.length.toLocaleString()} diagnostics`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
          tabIndex={0}
          className="wb-scroll max-h-[26rem] overflow-y-auto overscroll-contain border-y border-[var(--wb-line)]"
        >
          {rows.map((row) => {
            const matchedNodeId = row.path !== null ? nodeIdByPath.get(row.path) : undefined;
            return (
              <li
                key={`${row.code}\u0000${row.path ?? ''}\u0000${row.message}`}
                className="border-b border-[var(--wb-line)] py-3 last:border-b-0"
              >
                <div className="flex flex-wrap items-baseline gap-2">
                  <p className="text-sm font-semibold [overflow-wrap:anywhere]">
                    {formatDiagnosticTitle(row.code)}
                  </p>
                  <code
                    translate="no"
                    className="font-mono text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere]"
                  >
                    {row.code}
                  </code>
                </div>
                {matchedNodeId !== undefined && onOpenNode !== undefined ? (
                  <button
                    type="button"
                    onClick={() => onOpenNode(matchedNodeId)}
                    className="mt-0.5 flex min-h-11 sm:min-h-0 items-center text-left text-sm text-[var(--wb-accent)] [overflow-wrap:anywhere] hover:underline"
                  >
                    {row.path}
                  </button>
                ) : (
                  <p className="mt-0.5 text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere]">
                    {row.path ?? 'Whole repository'}
                  </p>
                )}
                <p className="mt-0.5 text-sm [overflow-wrap:anywhere]">{row.message}</p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
