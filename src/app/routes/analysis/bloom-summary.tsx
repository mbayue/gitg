import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { formatDiagnosticTitle } from '@/modules/answer';
import { useCredentialStore } from '@/modules/credential';
import {
  communityName,
  computeGraphInsights,
  type GraphInsights,
  type ParsedGraph,
} from '@/modules/graph';
import {
  formatCompletedAt,
  type SummaryDiagnosticRow,
  type SummaryPackageRow,
  summaryView,
  wasWatched,
} from '@/modules/summary';
import { count, PathText, type Row, Rows } from './bloom-panel';

const FIRST_PACKAGES = 6;
const FIRST_DIAGNOSTICS = 4;
const MAX_COMMUNITIES = 8;
/** A longer chain shows this many files at each end. */
const CHAIN_ENDS = 4;

export interface SummaryActions {
  /** Opens a file, folder or package by its key in the graph. */
  readonly openNode: (key: string, tab?: 'reach') => void;
  readonly openRoute: (from: string, to: string) => void;
  readonly lightCommunity: (community: number, name: string) => void;
  /** Lights up a file's petal while its row has the pointer or the focus. */
  readonly pointAt: (key: string | null) => void;
}

/**
 * The Summary in Bloom (Spec #87, ticket #96): every fact about the
 * repository, beside the flowers it is about. Without a graph it still shows what the
 * stored `Analysis` says.
 */
export function BloomSummary({
  view,
  graph,
  fileName,
  colorOf,
  actions,
}: {
  readonly view: AnalysisView;
  readonly graph: ParsedGraph | null;
  /** A file's name in the garden, unlike that of any other file. */
  readonly fileName: (key: string) => string | undefined;
  /** The colour a file's petal has in the picture. */
  readonly colorOf: (key: string) => string | undefined;
  readonly actions: SummaryActions;
}): ReactNode {
  const hasToken = useCredentialStore((state) => state.hasToken);
  const pageLoadedAt = useRef(performance.timeOrigin).current;
  const model = summaryView(view, { pageLoadedAt, watched: wasWatched(view.id) });
  const completed = formatCompletedAt(model.completedAt);
  const insights = useMemo(() => (graph === null ? null : computeGraphInsights(graph)), [graph]);
  const keyByPath = useMemo(() => {
    const keys = new Map<string, string>();
    for (const { key, attributes } of graph?.nodes ?? []) {
      if (attributes.path !== '' && !keys.has(attributes.path)) keys.set(attributes.path, key);
    }
    return keys;
  }, [graph]);
  const isSampled = insights !== null && insights.candidatesChecked < insights.totalFiles;
  const when =
    completed === null
      ? ''
      : model.alreadySaved
        ? `Saved result, analyzed ${completed}`
        : `Analyzed ${completed}`;

  return (
    <>
      <div className="-my-2 flex flex-wrap items-center gap-x-4">
        {when !== '' && <p className="bloom-small">{when}</p>}
        <CopyLink />
      </div>
      {model.truncated && (
        <p className="font-bold">
          This repository is large, so some analysis limits were reached and these counts may be
          incomplete.
        </p>
      )}
      {hasToken && <p>Ask gitg is public-only, so it is hidden while a GitHub token is in use.</p>}
      <Facts counts={model.counts} insights={insights} />
      {insights !== null && (
        <>
          <KeyFiles insights={insights} fileName={fileName} colorOf={colorOf} actions={actions} />
          <Communities
            insights={insights}
            fileName={fileName}
            colorOf={colorOf}
            actions={actions}
          />
          {insights.longestChain !== null && (
            <LongestChain
              chain={insights.longestChain}
              sampled={isSampled ? insights.candidatesChecked : null}
              actions={actions}
            />
          )}
        </>
      )}
      <Packages rows={model.packages} keyByPath={keyByPath} onOpen={actions.openNode} />
      <Diagnostics rows={model.diagnostics} keyByPath={keyByPath} onOpen={actions.openNode} />
    </>
  );
}

/** The size of the `Repository` in words. What was not recorded is left out. */
function Facts({
  counts: { files: recorded, packages, dependencies, diagnostics },
  insights,
}: {
  readonly counts: ReturnType<typeof summaryView>['counts'];
  readonly insights: GraphInsights | null;
}): ReactNode {
  const files = recorded ?? insights?.totalFiles ?? null;
  const reach = insights?.maxBlastRadius ?? 0;
  return (
    <section aria-label="Repository facts" className="flex flex-col gap-2">
      {files !== null && (
        <p className="bloom-lead">
          <strong>{count(files, 'file')}</strong>
          {packages > 0 && ` in ${count(packages, 'package')}`}
          {insights !== null &&
            (insights.totalImports === 0 ? (
              ', and none imports another'
            ) : (
              <>
                , tied together by <strong>{count(insights.totalImports, 'import')}</strong>
              </>
            ))}
          .
          {dependencies > 0 &&
            ` It lists ${count(dependencies, 'package dependency', 'package dependencies')}.`}
        </p>
      )}
      {insights !== null && reach > 0 && (
        <p>
          A change to one file can reach up to <strong>{count(reach, 'other file')}</strong>
          {insights.candidatesChecked < insights.totalFiles &&
            `, as far as the ${insights.candidatesChecked.toLocaleString()} files checked show`}
          .
        </p>
      )}
      {diagnostics > 0 && (
        <p>
          {diagnostics === 1 ? '1 issue was' : `${diagnostics.toLocaleString()} issues were`} found
          while analyzing it.
        </p>
      )}
    </section>
  );
}

function CopyLink(): ReactNode {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return undefined;
    const timer = setTimeout(() => setState('idle'), 1_500);
    return () => clearTimeout(timer);
  }, [state]);

  async function onCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(globalThis.location.href);
      setState('copied');
    } catch {
      setState('failed');
    }
  }

  return (
    <>
      <button type="button" className="bloom-link" onClick={() => void onCopy()}>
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

function KeyFiles({
  insights,
  fileName,
  colorOf,
  actions,
}: {
  readonly insights: GraphInsights;
  readonly fileName: (key: string) => string | undefined;
  readonly colorOf: (key: string) => string | undefined;
  readonly actions: SummaryActions;
}): ReactNode {
  const [rank, setRank] = useState<'connected' | 'blast'>('connected');
  const isBlast = rank === 'blast';
  const files = isBlast ? insights.largestBlastRadius : insights.mostConnected;
  const rowOf = (file: (typeof files)[number]): Row => ({
    key: file.nodeId,
    name: fileName(file.nodeId) ?? file.label,
    ...(file.path !== (fileName(file.nodeId) ?? file.label) && { under: file.path }),
    value: isBlast ? `reaches ${count(file.blastCount, 'file')}` : count(file.degree, 'import'),
    color: colorOf(file.nodeId),
    onOpen: () => actions.openNode(file.nodeId, isBlast ? 'reach' : undefined),
    onPoint: (isPointed) => actions.pointAt(isPointed ? file.nodeId : null),
  });
  return (
    <section aria-label="Key files">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="sum-heading">Key files</h2>
        <fieldset aria-label="Rank key files by" className="flex gap-1.5">
          {(['connected', 'blast'] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              className="sum-choice"
              aria-pressed={rank === choice}
              onClick={() => setRank(choice)}
            >
              {choice === 'blast' ? 'Blast radius' : 'Connected'}
            </button>
          ))}
        </fieldset>
      </div>
      {files.length === 0 ? (
        <p>{isBlast ? 'No file is imported by another.' : 'No file imports another.'}</p>
      ) : (
        <Rows key={rank} items={files} rowOf={rowOf} moreLabel="Show more" first={files.length} />
      )}
    </section>
  );
}

function Communities({
  insights,
  fileName,
  colorOf,
  actions,
}: {
  readonly insights: GraphInsights;
  readonly fileName: (key: string) => string | undefined;
  readonly colorOf: (key: string) => string | undefined;
  readonly actions: SummaryActions;
}): ReactNode {
  const areas = insights.areas.slice(0, MAX_COMMUNITIES);
  const largest = Math.max(1, ...areas.map((area) => area.fileCount));
  const rowOf = (area: (typeof areas)[number]): Row => {
    const name = communityName(fileName(area.hubNodeId) ?? area.hubLabel);
    return {
      key: String(area.community),
      name,
      value: count(area.fileCount, 'file'),
      share: (100 * area.fileCount) / largest,
      color: colorOf(area.hubNodeId),
      onOpen: () => actions.lightCommunity(area.community, name),
    };
  };
  return (
    <section aria-label="Communities">
      <h2 className="sum-heading">Communities</h2>
      {areas.length === 0 ? (
        <p>No communities recorded for this repository.</p>
      ) : (
        <>
          <p>
            Files that import each other a lot, named after the busiest one. Choose a community to
            light it up.
          </p>
          <Rows items={areas} rowOf={rowOf} moreLabel="Show more" first={areas.length} />
        </>
      )}
    </section>
  );
}

function LongestChain({
  chain: { origin, target, depth, chain },
  sampled,
  actions,
}: {
  readonly chain: NonNullable<GraphInsights['longestChain']>;
  /** How many files were looked at, when that was not all of them. */
  readonly sampled: number | null;
  readonly actions: SummaryActions;
}): ReactNode {
  const hidden = chain.length > CHAIN_ENDS * 2 ? chain.length - CHAIN_ENDS * 2 : 0;
  const steps = hidden === 0 ? chain : [...chain.slice(0, CHAIN_ENDS), ...chain.slice(-CHAIN_ENDS)];
  return (
    <section aria-label="Longest import chain">
      <h2 className="sum-heading">Longest import chain</h2>
      <p className="[overflow-wrap:anywhere]">
        A change to{' '}
        <strong translate="no" title={origin.attributes.path}>
          {origin.attributes.label}
        </strong>{' '}
        can travel through {count(depth, 'import')} to reach{' '}
        <strong translate="no" title={target.attributes.path}>
          {target.attributes.label}
        </strong>
        {sampled === null ? '.' : `, as far as the ${sampled.toLocaleString()} files checked show.`}
      </p>
      <ol aria-label="Files on the way" className="sum-chain">
        {steps.map((step, index) => (
          <Fragment key={step.key}>
            {index === CHAIN_ENDS && hidden > 0 && (
              <li className="sum-gap">… {hidden.toLocaleString()} more …</li>
            )}
            <li>
              <button
                type="button"
                translate="no"
                className="bloom-inline"
                title={step.attributes.path}
                onClick={() => actions.openNode(step.key)}
                onPointerEnter={() => actions.pointAt(step.key)}
                onPointerLeave={() => actions.pointAt(null)}
                onFocus={() => actions.pointAt(step.key)}
                onBlur={() => actions.pointAt(null)}
              >
                {step.attributes.label}
              </button>
            </li>
          </Fragment>
        ))}
      </ol>
      <button
        type="button"
        className="bloom-link"
        onClick={() => actions.openRoute(origin.key, target.key)}
      >
        Show this route
      </button>
    </section>
  );
}

interface StoredListProps<Item> {
  readonly rows: readonly Item[];
  readonly keyByPath: ReadonlyMap<string, string>;
  readonly onOpen: (key: string) => void;
}

function Packages({ rows, keyByPath, onOpen }: StoredListProps<SummaryPackageRow>): ReactNode {
  const rowOf = (row: SummaryPackageRow): Row => {
    const key = keyByPath.get(row.path);
    return {
      key: `${row.path}\u0000${row.ecosystem}\u0000${row.name}`,
      name: row.name,
      under: `${row.path}, ${row.ecosystem}`,
      value: count(row.dependencies, 'dependency', 'dependencies'),
      ...(key !== undefined && { onOpen: () => onOpen(key) }),
    };
  };
  return (
    <section aria-label="Packages">
      <h2 className="sum-heading">Packages</h2>
      {rows.length === 0 ? (
        <p>
          No workspace packages were found. The repository is a single package or has no manifests.
        </p>
      ) : (
        <Rows
          items={rows}
          rowOf={rowOf}
          first={FIRST_PACKAGES}
          moreLabel={`List all ${count(rows.length, 'package')}`}
        />
      )}
    </section>
  );
}

function Diagnostics({
  rows,
  keyByPath,
  onOpen,
}: StoredListProps<SummaryDiagnosticRow>): ReactNode {
  const [shown, setShown] = useState(FIRST_DIAGNOSTICS);
  return (
    <section aria-label="Diagnostics">
      <h2 className="sum-heading">Diagnostics</h2>
      {rows.length === 0 ? (
        <p>No analysis issues were reported.</p>
      ) : (
        <>
          <p>Issues found while analyzing this repository. Some results may be incomplete.</p>
          <ul className="mt-2 flex flex-col gap-3">
            {rows.slice(0, shown).map((row) => {
              const key = row.path === null ? undefined : keyByPath.get(row.path);
              return (
                <li
                  key={`${row.code}\u0000${row.path ?? ''}\u0000${row.message}`}
                  className="[overflow-wrap:anywhere]"
                >
                  <p>
                    <strong>{formatDiagnosticTitle(row.code)}</strong>{' '}
                    <span translate="no" className="bloom-code">
                      {row.code}
                    </span>
                  </p>
                  {key === undefined || row.path === null ? (
                    <p className="bloom-small">{row.path ?? 'Whole repository'}</p>
                  ) : (
                    <button
                      type="button"
                      translate="no"
                      className="bloom-inline bloom-small"
                      onClick={() => onOpen(key)}
                    >
                      <PathText text={row.path} />
                    </button>
                  )}
                  <p className="bloom-small">{row.message}</p>
                </li>
              );
            })}
          </ul>
          {rows.length > shown && (
            <button
              type="button"
              className="bloom-link"
              onClick={() => setShown((current) => current + 100)}
            >
              Show more of {rows.length.toLocaleString()}
            </button>
          )}
        </>
      )}
    </section>
  );
}
