import { type ReactNode, useMemo } from 'react';
import type { AnalysisView } from '@/api/contracts';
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
 * The Node Inspector rail (Spec #67 story 12–15): instant deterministic facts
 * for the selected node — identity, `Package`/`Community` badges, recorded
 * metrics only, clickable incoming/outgoing connections, and one-tap local
 * actions. Every click here resolves locally against the loaded `Graph`;
 * nothing in this component can issue an Ask request.
 */

const MAX_DECLARED_DEPENDENCIES_SHOWN = 20;

const ACTION_CLASS =
  'inline-flex min-h-11 scroll-mt-24 items-center justify-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3.5 text-sm font-medium text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]';

function Badge({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="rounded-[var(--radius-sm)] bg-[var(--accent-soft)] px-2 py-1 text-xs font-medium text-[var(--card-ink)]">
      {children}
    </span>
  );
}

function Metric({ label, value }: { readonly label: string; readonly value: number }): ReactNode {
  return (
    <div className="rounded-[var(--radius-sm)] bg-[var(--field)] px-2.5 py-2 text-center">
      <dt className="text-[var(--card-muted)] text-xs">{label}</dt>
      <dd className="font-semibold text-[var(--card-ink)] tabular-nums">{value}</dd>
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
      <h3 className="text-[var(--card-muted)] text-xs font-medium">
        {heading} ({connections.length})
      </h3>
      {connections.length === 0 ? (
        <p className="mt-1.5 text-[var(--card-muted)] text-sm">None recorded.</p>
      ) : (
        <ul className="mt-1.5 space-y-1.5">
          {connections.map((item) => (
            <li key={`${item.key}:${item.edgeType}`}>
              <button
                type="button"
                onClick={() => onSelect(item.key)}
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--pill)] px-3 py-2 text-left transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-[var(--card-ink)]">
                    {item.label}
                  </span>
                  <span className="block truncate text-xs text-[var(--card-muted)]">
                    {item.path}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-[var(--card-muted)]">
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
}: {
  readonly graph: ParsedGraph;
  readonly view: AnalysisView;
  readonly nodeId: string;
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

  const shownDependencies = inspection.declaredDependencies.slice(
    0,
    MAX_DECLARED_DEPENDENCIES_SHOWN,
  );
  const hiddenDependencyCount = inspection.declaredDependencies.length - shownDependencies.length;

  const close = (): void => {
    selectNode(null);
    clearFocus();
  };

  return (
    <section aria-label="Node inspector">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate font-semibold text-[var(--card-ink)]">{inspection.label}</h2>
          <p className="mt-0.5 text-[var(--card-muted)] text-xs [overflow-wrap:anywhere]">
            {inspection.path || inspection.kind}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close inspector"
          onClick={close}
          className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-sm text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
        >
          Close
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        <Badge>{inspection.kind}</Badge>
        {inspection.fileClass !== undefined && <Badge>{inspection.fileClass}</Badge>}
        {inspection.packages.map((pkg) => (
          <Badge key={pkg.manifestPath}>Package: {pkg.name ?? pkg.manifestPath}</Badge>
        ))}
        {inspection.community !== undefined && (
          <Badge>
            Community {inspection.community}
            {inspection.communityFileCount === undefined
              ? ''
              : ` · ${inspection.communityFileCount} files`}
          </Badge>
        )}
      </div>

      {metrics.length > 0 && (
        <dl className="mt-3 grid grid-cols-3 gap-1.5">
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
            onClick={() =>
              actions.blastRadius && setFocus(actions.blastRadius.ids, actions.blastRadius.label)
            }
          >
            Trace blast radius
          </button>
        )}
        {actions.community !== null && (
          <button
            type="button"
            className={ACTION_CLASS}
            onClick={() =>
              actions.community && setFocus(actions.community.ids, actions.community.label)
            }
          >
            Focus community
          </button>
        )}
        {actions.dependents !== null && (
          <button
            type="button"
            className={ACTION_CLASS}
            onClick={() =>
              actions.dependents && setFocus(actions.dependents.ids, actions.dependents.label)
            }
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
          <h3 className="text-[var(--card-muted)] text-xs font-medium">
            Declared dependencies ({inspection.declaredDependencies.length})
          </h3>
          <ul className="mt-1.5 space-y-1 text-sm text-[var(--card-ink)]">
            {shownDependencies.map((dependency) => (
              <li
                key={`${dependency.manifestPath}:${dependency.name}:${dependency.kind}`}
                className="[overflow-wrap:anywhere]"
              >
                {dependency.name}
                {dependency.versionSpec !== undefined ? ` ${dependency.versionSpec}` : ''}
                <span className="text-[var(--card-muted)]"> · {dependency.kind}</span>
              </li>
            ))}
          </ul>
          {hiddenDependencyCount > 0 && (
            <p className="mt-1 text-[var(--card-muted)] text-xs">+{hiddenDependencyCount} more</p>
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
