import { type ReactNode, useMemo } from 'react';
import type { AnalysisDependency, AnalysisView } from '@/api/contracts';
import {
  dependentsFocus,
  focusCommunityAction,
  type InspectorConnection,
  inspectNode,
  type NodeInspection,
  type ParsedGraph,
  traceBlastRadiusFocus,
  useGraphUiStore,
} from '@/modules/graph';

/**
 * The Node Inspector rail (Spec #67 story 12-15): instant deterministic facts
 * for the selected node — identity, package and community metadata, recorded
 * metrics only, clickable incoming/outgoing connections, and one-tap local
 * actions. Every click here resolves locally against the loaded `Graph`;
 * nothing in this component can issue an Ask request.
 */

const MAX_DECLARED_DEPENDENCIES_SHOWN = 20;

/**
 * Unique React keys for declared dependency rows. A requirements file can list
 * one package twice with different specs or markers, or even twice verbatim,
 * so the row identity includes the spec and reference plus a repeat count.
 */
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

const ACTION_CLASS =
  'inline-flex min-h-11 sm:min-h-9 scroll-mt-24 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100';

function Metric({ label, value }: { readonly label: string; readonly value: number }): ReactNode {
  return (
    <div className="bg-[var(--wb-surface)]/45 px-2.5 py-2">
      <dt className="text-sm text-[var(--wb-muted)]">{label}</dt>
      <dd className="text-body font-semibold text-[var(--wb-ink)] tabular-nums">{value}</dd>
    </div>
  );
}

function ConnectionList({
  heading,
  connections,
  onSelect,
}: {
  readonly heading: string;
  readonly connections: readonly InspectorConnection[];
  readonly onSelect: (key: string) => void;
}): ReactNode {
  return (
    <div>
      <h3 className="text-sm font-medium text-[var(--wb-muted)]">
        {heading} ({connections.length})
      </h3>
      {connections.length === 0 ? (
        <p className="mt-1.5 text-sm text-[var(--wb-muted)]">None recorded.</p>
      ) : (
        <ul className="mt-1.5 divide-y divide-[var(--wb-line)] border-y border-[var(--wb-line)]">
          {connections.map((item) => (
            <li key={`${item.key}:${item.edgeType}`}>
              <button
                type="button"
                onClick={() => onSelect(item.key)}
                className="flex min-h-11 w-full items-center justify-between gap-2 px-1.5 py-2 text-left transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-accent-soft)]"
              >
                <span className="min-w-0" translate="no">
                  <span className="block truncate text-sm font-medium text-[var(--wb-ink)]">
                    {item.label}
                  </span>
                  <span className="block truncate text-sm text-[var(--wb-muted)]">{item.path}</span>
                </span>
                <span className="shrink-0 text-sm text-[var(--wb-muted)]">
                  {item.edgeType}
                  {item.typeOnly ? ' · type-only' : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NodeInspector({
  graph,
  view,
  nodeId,
  onFocusNodes,
}: {
  readonly graph: ParsedGraph;
  readonly view: AnalysisView;
  readonly nodeId: string;
  readonly onFocusNodes?: (nodeIds: readonly string[]) => void;
}): ReactNode {
  const selectNode = useGraphUiStore((state) => state.selectNode);
  const setFocus = useGraphUiStore((state) => state.setFocus);
  const clearFocus = useGraphUiStore((state) => state.clearFocus);
  const hasFocus = useGraphUiStore((state) => state.focusedIds.length > 0);

  const inspection: NodeInspection | null = useMemo(
    () => inspectNode(graph, view, nodeId),
    [graph, view, nodeId],
  );

  const actions = useMemo(() => {
    if (inspection === null) return null;
    return {
      blastRadius: traceBlastRadiusFocus(graph, inspection.key),
      community: focusCommunityAction(graph, inspection.key),
      dependents: dependentsFocus(graph, inspection.key),
    };
  }, [graph, inspection]);

  if (inspection === null || actions === null) return null;

  const metrics: readonly { readonly label: string; readonly value: number }[] = [
    ...(inspection.metrics === undefined
      ? []
      : [
          { label: 'LOC', value: inspection.metrics.loc },
          { label: 'Complexity', value: inspection.metrics.complexityScore },
          { label: 'Exports', value: inspection.metrics.exportCount },
        ]),
    ...(inspection.importsIn === undefined
      ? []
      : [{ label: 'Imports in', value: inspection.importsIn }]),
    ...(inspection.importsOut === undefined
      ? []
      : [{ label: 'Imports out', value: inspection.importsOut }]),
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
      : [{ label: 'Prod deps', value: inspection.prodDependencyCount }]),
    ...(inspection.devDependencyCount === undefined
      ? []
      : [{ label: 'Dev deps', value: inspection.devDependencyCount }]),
  ];

  const shownDependencies = keyedDependencies(
    inspection.declaredDependencies.slice(0, MAX_DECLARED_DEPENDENCIES_SHOWN),
  );
  const hiddenDependencyCount = inspection.declaredDependencies.length - shownDependencies.length;

  const close = (): void => {
    selectNode(null);
    clearFocus();
  };

  return (
    <section aria-label="Node inspector">
      <div className="sticky top-0 z-10 -mx-3 lg:-mx-4 mb-3 flex items-start justify-between gap-2 border-b border-[var(--wb-line)] bg-[var(--wb-panel)]/95 px-3 lg:px-4 py-2.5 backdrop-blur-xs">
        <div className="min-w-0">
          <h2 translate="no" className="truncate text-body font-semibold text-[var(--wb-ink)]">
            {inspection.label}
          </h2>
          <p
            translate="no"
            className="mt-0.5 text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere]"
          >
            {inspection.path || inspection.kind}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close inspector"
          onClick={close}
          className="inline-flex min-h-11 sm:min-h-9 shrink-0 items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100"
        >
          Close
        </button>
      </div>

      {/* Plain typographic metadata strip instead of decorative badge pills. */}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--wb-muted)]">
        <span className="font-medium text-[var(--wb-ink)]">{inspection.kind}</span>
        {inspection.fileClass !== undefined && (
          <>
            <span aria-hidden="true">·</span>
            <span>{inspection.fileClass}</span>
          </>
        )}
        {inspection.packages.map((pkg) => (
          <span key={pkg.manifestPath} className="inline-flex items-center gap-2">
            <span aria-hidden="true">·</span>
            <span translate="no">Package: {pkg.name ?? pkg.manifestPath}</span>
          </span>
        ))}
        {inspection.community !== undefined && (
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true">·</span>
            <span>
              Community {inspection.community}
              {inspection.communityFileCount === undefined
                ? ''
                : ` (${inspection.communityFileCount} files)`}
            </span>
          </span>
        )}
      </p>

      {metrics.length > 0 && (
        <dl className="mt-3 grid grid-cols-3 gap-px overflow-hidden rounded-[var(--radius-sm)] border border-[var(--wb-line)] bg-[var(--wb-line)]">
          {metrics.map((metric) => (
            <Metric key={metric.label} label={metric.label} value={metric.value} />
          ))}
        </dl>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5">
        {actions.blastRadius !== null && (
          <button
            type="button"
            className={ACTION_CLASS}
            onClick={() => {
              if (actions.blastRadius === null) return;
              setFocus(actions.blastRadius.ids, actions.blastRadius.label);
              onFocusNodes?.(actions.blastRadius.ids);
            }}
          >
            Trace blast radius
          </button>
        )}
        {actions.community !== null && (
          <button
            type="button"
            className={ACTION_CLASS}
            onClick={() => {
              if (actions.community === null) return;
              setFocus(actions.community.ids, actions.community.label);
              onFocusNodes?.(actions.community.ids);
            }}
          >
            Focus community
          </button>
        )}
        {actions.dependents !== null && (
          <button
            type="button"
            className={ACTION_CLASS}
            onClick={() => {
              if (actions.dependents === null) return;
              setFocus(actions.dependents.ids, actions.dependents.label);
              onFocusNodes?.(actions.dependents.ids);
            }}
          >
            Who depends on this?
          </button>
        )}
        {hasFocus && (
          <button type="button" className={ACTION_CLASS} onClick={() => clearFocus()}>
            Clear focus
          </button>
        )}
      </div>

      {shownDependencies.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-medium text-[var(--wb-muted)]">
            Declared dependencies ({inspection.declaredDependencies.length})
          </h3>
          <ul className="mt-1.5 divide-y divide-[var(--wb-line)] border-y border-[var(--wb-line)] text-sm text-[var(--wb-ink)]">
            {shownDependencies.map(({ key, dependency }) => (
              <li key={key} translate="no" className="py-1.5 [overflow-wrap:anywhere]">
                {dependency.name}
                {dependency.versionSpec !== undefined ? ` ${dependency.versionSpec}` : ''}
                <span className="text-[var(--wb-muted)]"> · {dependency.kind}</span>
              </li>
            ))}
          </ul>
          {hiddenDependencyCount > 0 && (
            <p className="mt-1.5 text-sm text-[var(--wb-muted)]">+{hiddenDependencyCount} more</p>
          )}
        </div>
      )}

      <div className="mt-4 space-y-4">
        <ConnectionList
          heading="Incoming"
          connections={inspection.incoming}
          onSelect={(key) => selectNode(key)}
        />
        <ConnectionList
          heading="Outgoing"
          connections={inspection.outgoing}
          onSelect={(key) => selectNode(key)}
        />
      </div>
    </section>
  );
}
