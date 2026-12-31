import { type ReactNode, useMemo } from 'react';
import {
  communityName,
  type FocusGraphDirection,
  formatFileClassLabel,
  type ParsedGraph,
  resolveFocusGraph,
} from '@/modules/graph';
import { type AnswerFacts, limitRows, useAnswerFacts } from './facts';
import { type AnswerGarden, type AnswerRow, plural } from './garden';
import {
  type BlastRadiusResult,
  type BlastRadiusRow,
  type CommunityRow,
  findGraphNode,
  type HubFileRow,
  hubNode,
  type ImporterRow,
  selectBlastRadiusRows,
  selectCommunityRows,
  selectFileKindBreakdown,
  selectHubFiles,
  selectImporterRows,
} from './graph-facts';
import { EmptyState, MissingAnalysis, TruncationNote } from './parts';
import { Cell, CountNote, HeadCell } from './tables';

/**
 * The graph-backed `Answer component`s and the `FocusGraph` stage
 * direction. Every row is read from the loaded `ParsedGraph` snapshot by
 * the selectors in `graph-facts.ts`; the model only chooses the component
 * and an optional selector copied from the question (ADR 0009). Row taps
 * fly the Sigma camera through the `selectGraphNode`/`focusGraph` seams
 * and never call the Ask API.
 */

/** The calm line a missed `FocusGraph` target and a missing blast seed share. */
export const NO_MATCHING_NODES = 'No matching nodes were found in the graph.';

/**
 * A graph table row: the whole row is the target (tap anywhere), focusable,
 * so Enter or Space on a keyboard does the same thing.
 */
function GraphRow({
  label,
  onAction,
  children,
}: {
  readonly label: string;
  readonly onAction: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <tr
      tabIndex={0}
      aria-label={label}
      onClick={onAction}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onAction();
        }
      }}
      className="cursor-pointer border-[var(--wb-line)] border-b align-top transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-accent-soft)] focus-visible:outline-2 focus-visible:outline-[var(--wb-accent)] focus-visible:-outline-offset-2"
    >
      {children}
    </tr>
  );
}

/** A file in the garden: its petal, its own name there, and its path where that says more. */
function fileRow(
  facts: AnswerFacts,
  { nodeId, label, path }: Pick<HubFileRow, 'nodeId' | 'label' | 'path'>,
): Pick<AnswerRow, 'key' | 'name' | 'under' | 'nodeId'> {
  const name = facts.garden?.fileName(nodeId) ?? label;
  return { key: nodeId, name, nodeId, ...(path !== name && { under: path }) };
}

const noMatch = (facts: AnswerFacts): string =>
  facts.garden === undefined ? NO_MATCHING_NODES : 'Nothing in this repository matches that.';

/** A hub row tap: select the file on the graph. Zero Ask calls. */
export function focusHubRow(facts: AnswerFacts, row: HubFileRow): void {
  if (facts.selectGraphNode !== undefined) {
    facts.selectGraphNode(row.nodeId);
    return;
  }
  facts.focusGraph?.({ direction: { kind: 'blastRadius', nodeId: row.nodeId } });
}

/** A blast-radius row tap: select the impacted file. Zero Ask calls. */
export function focusBlastRow(facts: AnswerFacts, row: BlastRadiusRow): void {
  if (facts.selectGraphNode !== undefined) {
    facts.selectGraphNode(row.nodeId);
    return;
  }
  facts.focusGraph?.({ direction: { kind: 'blastRadius', nodeId: row.nodeId } });
}

/**
 * The Blast radius answer's action: open the workspace's blast radius view
 * for the resolved seed node. Zero Ask calls; a missing seam or a missing
 * seed leaves the graph as it is (ADR 0011).
 */
export function openBlastView(facts: AnswerFacts, result: BlastRadiusResult): void {
  if (result.seed === null) return;
  facts.openBlastView?.(result.seed.nodeId);
}

/** A community row tap: focus the whole cluster. Zero Ask calls. */
export function focusCommunityRow(facts: AnswerFacts, row: CommunityRow): void {
  if (facts.focusGraph !== undefined) {
    facts.focusGraph({ direction: { kind: 'community', community: row.community } });
    return;
  }
  facts.selectGraphNode?.(row.hubNodeId);
}

/** A file-kind row tap: focus every file of that class. Zero Ask calls. */
export function focusFileKindRow(facts: AnswerFacts, row: { readonly fileClass: string }): void {
  facts.focusGraph?.({ direction: { kind: 'fileClass', fileClass: row.fileClass } });
}

/** `HubFilesTable` — file nodes ranked by import degree. */
export function HubFilesTableView({
  fileClass,
  limit,
}: {
  readonly fileClass?: string | null;
  readonly limit?: number | null;
}): ReactNode {
  const facts = useAnswerFacts();
  const graph = facts?.graph ?? null;
  // An empty value is a `FilterBy` set to "All".
  const wantedClass = (fileClass ?? '').trim().toLowerCase();
  const all = useMemo(
    () =>
      graph === null
        ? []
        : selectHubFiles(graph).filter(
            (row) => wantedClass === '' || row.fileClass === wantedClass,
          ),
    [graph, wantedClass],
  );
  if (facts === null) return <MissingAnalysis />;
  if (graph === null) return <EmptyState>The graph is still loading.</EmptyState>;
  const window = limitRows(all, limit ?? undefined);

  return (
    <section aria-label="Most connected files" className="flex flex-col gap-2">
      <TruncationNote view={facts.view} />
      <CountNote shown={window.rows.length} total={window.total} noun="files" singular="file" />
      {window.total === 0 ? (
        <EmptyState>No files match this filter.</EmptyState>
      ) : facts.garden !== undefined ? (
        facts.garden.rows({
          items: all,
          first: window.rows.length,
          rowOf: (row) => ({
            ...fileRow(facts, row),
            value: plural(row.importsIn + row.importsOut, 'import'),
            onUse: () => focusHubRow(facts, row),
          }),
        })
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell>File</HeadCell>
                <HeadCell hiddenInNarrow>Path</HeadCell>
                <HeadCell alignRight>Imported by</HeadCell>
                <HeadCell alignRight>Imports</HeadCell>
                <HeadCell hiddenInNarrow alignRight>
                  Community
                </HeadCell>
              </tr>
            </thead>
            <tbody>
              {window.rows.map((row) => (
                <GraphRow
                  key={row.nodeId}
                  label={`Select ${row.path}`}
                  onAction={() => focusHubRow(facts, row)}
                >
                  <Cell strong>
                    <span translate="no">{row.label}</span>
                    <span
                      translate="no"
                      className="mt-0.5 block font-normal text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere] @md:hidden"
                    >
                      {row.path}
                    </span>
                  </Cell>
                  <Cell hiddenInNarrow>
                    <span translate="no" className="[overflow-wrap:anywhere]">
                      {row.path}
                    </span>
                  </Cell>
                  <Cell alignRight>{row.importsIn.toLocaleString()}</Cell>
                  <Cell alignRight>{row.importsOut.toLocaleString()}</Cell>
                  <Cell hiddenInNarrow alignRight>
                    {row.community === undefined ? '—' : row.community}
                  </Cell>
                </GraphRow>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** `BlastRadiusTable` — impacted files grouped/ordered by hop depth. */
export function BlastRadiusTableView({
  target,
  maxDepth,
  limit,
}: {
  readonly target?: string | null;
  readonly maxDepth?: number | null;
  readonly limit?: number | null;
}): ReactNode {
  const facts = useAnswerFacts();
  const graph = facts?.graph ?? null;
  const result = useMemo(
    () =>
      graph === null
        ? { seed: null, rows: [], total: 0, missingTarget: false }
        : selectBlastRadiusRows(graph, target ?? undefined, maxDepth ?? undefined),
    [graph, target, maxDepth],
  );
  if (facts === null) return <MissingAnalysis />;
  if (graph === null) return <EmptyState>The graph is still loading.</EmptyState>;
  if (result.missingTarget || result.seed === null) {
    return <EmptyState>{noMatch(facts)}</EmptyState>;
  }
  const window = limitRows(result.rows, limit ?? undefined);
  const direct = result.rows.reduce((count, row) => (row.hop === 1 ? count + 1 : count), 0);
  const transitive = result.total - direct;
  const seedName = fileRow(facts, result.seed).name;

  return (
    <section aria-label={`Blast radius of ${result.seed.label}`} className="flex flex-col gap-2">
      <TruncationNote view={facts.view} />
      {facts.garden !== undefined ? (
        <p className="[overflow-wrap:anywhere]">
          A change to <strong translate="no">{seedName}</strong> can reach{' '}
          <strong>{plural(result.total, 'other file')}</strong>
          {result.total === 0 ? '.' : `, ${direct.toLocaleString()} of them directly.`}
        </p>
      ) : (
        <>
          <p className="text-[var(--wb-muted)] text-sm [overflow-wrap:anywhere]">
            Impacted by{' '}
            <span translate="no" className="font-mono">
              {result.seed.path}
            </span>
          </p>
          <p className="text-sm text-[var(--wb-muted)]">
            {direct.toLocaleString()} direct · {transitive.toLocaleString()} transitive
          </p>
          <CountNote
            shown={window.rows.length}
            total={result.total}
            noun="impacted files"
            singular="impacted file"
          />
        </>
      )}
      {facts.openBlastView !== undefined && (
        <button
          type="button"
          onClick={() => openBlastView(facts, result)}
          className="inline-flex min-h-11 items-center self-start rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3.5 text-sm font-medium text-[var(--wb-ink)] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-[var(--wb-accent)] focus-visible:outline-offset-2"
        >
          {facts.garden === undefined ? 'Open blast radius view' : 'Watch it spread'}
        </button>
      )}
      {result.total === 0 ? (
        <EmptyState>No other files import it, even indirectly.</EmptyState>
      ) : facts.garden !== undefined ? (
        facts.garden.rows({
          items: result.rows,
          first: window.rows.length,
          rowOf: (row) => ({
            ...fileRow(facts, row),
            value: plural(row.hop, 'step'),
            onUse: () => focusBlastRow(facts, row),
          }),
        })
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell alignRight>Hop</HeadCell>
                <HeadCell>File</HeadCell>
                <HeadCell hiddenInNarrow>Path</HeadCell>
                <HeadCell alignRight>Imported by</HeadCell>
              </tr>
            </thead>
            <tbody>
              {window.rows.map((row) => (
                <GraphRow
                  key={row.nodeId}
                  label={`Select ${row.path}`}
                  onAction={() => focusBlastRow(facts, row)}
                >
                  <Cell alignRight>{row.hop}</Cell>
                  <Cell strong>
                    <span translate="no">{row.label}</span>
                    <span
                      translate="no"
                      className="mt-0.5 block font-normal text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere] @md:hidden"
                    >
                      {row.path}
                    </span>
                  </Cell>
                  <Cell hiddenInNarrow>
                    <span translate="no" className="[overflow-wrap:anywhere]">
                      {row.path}
                    </span>
                  </Cell>
                  <Cell alignRight>{row.importsIn.toLocaleString()}</Cell>
                </GraphRow>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** An importer row tap: select the importing file. Zero Ask calls. */
export function focusImporterRow(facts: AnswerFacts, row: ImporterRow): void {
  if (facts.selectGraphNode !== undefined) {
    facts.selectGraphNode(row.nodeId);
    return;
  }
  facts.focusGraph?.({ direction: { kind: 'blastRadius', nodeId: row.nodeId } });
}

/** `ImportersTable` — the files that directly import the named file. */
export function ImportersTableView({
  target,
  limit,
}: {
  readonly target?: string | null;
  readonly limit?: number | null;
}): ReactNode {
  const facts = useAnswerFacts();
  const graph = facts?.graph ?? null;
  const result = useMemo(
    () =>
      graph === null
        ? { seed: null, rows: [], total: 0, missingTarget: false }
        : selectImporterRows(graph, target ?? undefined),
    [graph, target],
  );
  if (facts === null) return <MissingAnalysis />;
  if (graph === null) return <EmptyState>The graph is still loading.</EmptyState>;
  if (result.missingTarget || result.seed === null) {
    return <EmptyState>{noMatch(facts)}</EmptyState>;
  }
  const window = limitRows(result.rows, limit ?? undefined);

  return (
    <section aria-label={`Files that import ${result.seed.label}`} className="flex flex-col gap-2">
      <TruncationNote view={facts.view} />
      {facts.garden !== undefined ? (
        <p className="[overflow-wrap:anywhere]">
          <strong>{plural(result.total, 'file')}</strong>{' '}
          {result.total === 1 ? 'imports' : 'import'}{' '}
          <strong translate="no">{fileRow(facts, result.seed).name}</strong>.
        </p>
      ) : (
        <>
          <p className="text-[var(--wb-muted)] text-sm [overflow-wrap:anywhere]">
            Files that import{' '}
            <span translate="no" className="font-mono">
              {result.seed.path}
            </span>
          </p>
          <CountNote shown={window.rows.length} total={window.total} noun="files" singular="file" />
        </>
      )}
      {window.total === 0 ? (
        <EmptyState>No other files import it directly.</EmptyState>
      ) : facts.garden !== undefined ? (
        facts.garden.rows({
          items: result.rows,
          first: window.rows.length,
          rowOf: (row) => ({ ...fileRow(facts, row), onUse: () => focusImporterRow(facts, row) }),
        })
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell>File</HeadCell>
                <HeadCell hiddenInNarrow>Path</HeadCell>
                <HeadCell alignRight>Imported by</HeadCell>
                <HeadCell alignRight>Imports</HeadCell>
                <HeadCell hiddenInNarrow alignRight>
                  Community
                </HeadCell>
              </tr>
            </thead>
            <tbody>
              {window.rows.map((row) => (
                <GraphRow
                  key={row.nodeId}
                  label={`Select ${row.path}`}
                  onAction={() => focusImporterRow(facts, row)}
                >
                  <Cell strong>
                    <span translate="no">{row.label}</span>
                    <span
                      translate="no"
                      className="mt-0.5 block font-normal text-sm text-[var(--wb-muted)] [overflow-wrap:anywhere] @md:hidden"
                    >
                      {row.path}
                    </span>
                  </Cell>
                  <Cell hiddenInNarrow>
                    <span translate="no" className="[overflow-wrap:anywhere]">
                      {row.path}
                    </span>
                  </Cell>
                  <Cell alignRight>{row.importsIn.toLocaleString()}</Cell>
                  <Cell alignRight>{row.importsOut.toLocaleString()}</Cell>
                  <Cell hiddenInNarrow alignRight>
                    {row.community === undefined ? '—' : row.community}
                  </Cell>
                </GraphRow>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** `CommunityTable` — Louvain clusters with file counts and hub files. */
export function CommunityTableView({ limit }: { readonly limit?: number | null }): ReactNode {
  const facts = useAnswerFacts();
  const graph = facts?.graph ?? null;
  const all = useMemo(() => (graph === null ? [] : selectCommunityRows(graph)), [graph]);
  if (facts === null) return <MissingAnalysis />;
  if (graph === null) return <EmptyState>The graph is still loading.</EmptyState>;
  const window = limitRows(all, limit ?? undefined);

  return (
    <section aria-label="Communities" className="flex flex-col gap-2">
      <TruncationNote view={facts.view} />
      <CountNote
        shown={window.rows.length}
        total={window.total}
        noun="communities"
        singular="community"
      />
      {window.total === 0 ? (
        <EmptyState>No communities were recorded in this graph.</EmptyState>
      ) : facts.garden !== undefined ? (
        facts.garden.rows({
          items: all,
          first: window.rows.length,
          rowOf: (row) => {
            const kinds = row.topFileClasses
              .slice(0, 2)
              .map((kind) => formatFileClassLabel(kind).toLowerCase())
              .join(' and ');
            return {
              key: String(row.community),
              name: communityName(facts.garden?.fileName(row.hubNodeId) ?? row.hubLabel),
              ...(kinds !== '' && { under: `Mostly ${kinds}` }),
              value: plural(row.fileCount, 'file'),
              petalOf: row.hubNodeId,
              share: (100 * row.fileCount) / Math.max(1, all[0]?.fileCount ?? 1),
              onUse: () => focusCommunityRow(facts, row),
            };
          },
        })
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell>Community</HeadCell>
                <HeadCell alignRight>Files</HeadCell>
                <HeadCell>Hub file</HeadCell>
                <HeadCell hiddenInNarrow>Top kinds</HeadCell>
              </tr>
            </thead>
            <tbody>
              {window.rows.map((row) => (
                <GraphRow
                  key={row.community}
                  label={`Focus community ${row.community}`}
                  onAction={() => focusCommunityRow(facts, row)}
                >
                  <Cell strong>Community {row.community}</Cell>
                  <Cell alignRight>{row.fileCount.toLocaleString()}</Cell>
                  <Cell>
                    <span translate="no">{row.hubLabel}</span>
                  </Cell>
                  <Cell hiddenInNarrow>{row.topFileClasses.join(', ')}</Cell>
                </GraphRow>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** `FileKindBreakdown` — file counts by file class, as bars. */
export function FileKindBreakdownView(): ReactNode {
  const facts = useAnswerFacts();
  const graph = facts?.graph ?? null;
  const rows = useMemo(() => (graph === null ? [] : selectFileKindBreakdown(graph)), [graph]);
  if (facts === null) return <MissingAnalysis />;
  if (graph === null) return <EmptyState>The graph is still loading.</EmptyState>;

  return (
    <section aria-label="Files by kind" className="flex flex-col gap-2">
      <TruncationNote view={facts.view} />
      {rows.length === 0 ? (
        <EmptyState>No files were recorded in this graph.</EmptyState>
      ) : facts.garden !== undefined ? (
        facts.garden.rows({
          items: rows,
          first: rows.length,
          rowOf: (row) => ({
            key: row.fileClass,
            name: formatFileClassLabel(row.fileClass),
            value: `${plural(row.count, 'file')}, ${row.share}%`,
            share: row.share,
            onUse: () => focusFileKindRow(facts, row),
          }),
        })
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-[var(--wb-muted)]">
                <HeadCell>Kind</HeadCell>
                <HeadCell alignRight>Files</HeadCell>
                <HeadCell hiddenInNarrow>Share</HeadCell>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <GraphRow
                  key={row.fileClass}
                  label={`Focus ${row.fileClass} files`}
                  onAction={() => focusFileKindRow(facts, row)}
                >
                  <Cell strong>
                    <span translate="no">{row.fileClass}</span>
                  </Cell>
                  <Cell alignRight>{row.count.toLocaleString()}</Cell>
                  <Cell hiddenInNarrow>
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-24 overflow-hidden rounded-full bg-[var(--wb-surface)]">
                        <span
                          className="block h-full rounded-full bg-[var(--wb-accent)]"
                          style={{ width: `${row.share}%` }}
                        />
                      </span>
                      <span className="tabular-nums">{row.share}%</span>
                    </span>
                  </Cell>
                </GraphRow>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The name a `Community` goes by in the garden. */
export function communityLabel(
  garden: Pick<AnswerGarden, 'fileName'>,
  graph: ParsedGraph,
  community: number,
): string {
  const row = selectCommunityRows(graph).find((candidate) => candidate.community === community);
  return communityName(garden.fileName(row?.hubNodeId ?? '') ?? row?.hubLabel ?? 'other files');
}

export type FocusGraphKind =
  | 'hubs'
  | 'blastRadius'
  | 'package'
  | 'folder'
  | 'fileClass'
  | 'community'
  | 'diagnostics'
  | 'isolated';

export interface FocusGraphViewProps {
  readonly kind: FocusGraphKind;
  readonly target?: string | null;
  readonly community?: number | null;
  readonly limit?: number | null;
}

/**
 * Builds the `FocusGraphDirection` for one stage direction against the
 * loaded graph. A blast radius with no target seeds from the top hub; an
 * unknown community resolves to nothing, which the caller renders as the
 * calm miss note instead of moving the camera.
 */
export function buildFocusDirection(
  graph: Parameters<typeof findGraphNode>[0],
  props: FocusGraphViewProps,
): FocusGraphDirection | null {
  const target = props.target?.trim() || undefined;
  switch (props.kind) {
    case 'hubs':
      return props.limit === null || props.limit === undefined
        ? { kind: 'hubs' }
        : { kind: 'hubs', limit: props.limit };
    case 'blastRadius': {
      if (target === undefined) {
        const hub = hubNode(graph);
        return hub === undefined ? null : { kind: 'blastRadius', nodeId: hub.key };
      }
      const node = findGraphNode(graph, target);
      return node === undefined
        ? { kind: 'blastRadius', path: target }
        : { kind: 'blastRadius', nodeId: node.key };
    }
    case 'package':
      return target === undefined ? { kind: 'package' } : { kind: 'package', name: target };
    case 'folder':
      return target === undefined ? { kind: 'folder' } : { kind: 'folder', path: target };
    case 'fileClass':
      return { kind: 'fileClass', fileClass: target ?? '' };
    case 'community':
      return props.community === null || props.community === undefined
        ? null
        : { kind: 'community', community: props.community };
    case 'diagnostics':
      return { kind: 'diagnostics' };
    case 'isolated':
      return { kind: 'isolated' };
  }
}

/**
 * `FocusGraph` — the stage direction. It renders one explicit action the
 * person presses to move the `Graph` `Workspace`; rendering, streaming or
 * reopening an Answer never moves the graph on its own (ADR 0011). On a
 * miss it says so in a calm note.
 */
export function FocusGraphView({ kind, target, community, limit }: FocusGraphViewProps): ReactNode {
  const facts = useAnswerFacts();
  const graph = facts?.graph ?? null;
  const direction = useMemo(
    () => (graph === null ? null : buildFocusDirection(graph, { kind, target, community, limit })),
    [graph, kind, target, community, limit],
  );
  const diagnostics = facts?.view.diagnostics;
  const diagnosticPaths = useMemo(
    () => new Set((diagnostics ?? []).map((d) => d.path ?? '').filter(Boolean)),
    [diagnostics],
  );
  const resolved = useMemo(
    () =>
      graph === null || direction === null
        ? null
        : resolveFocusGraph(graph, direction, { diagnosticPaths }),
    [graph, direction, diagnosticPaths],
  );
  const garden = facts?.garden;
  const label = useMemo(
    () =>
      resolved === null
        ? ''
        : garden !== undefined && graph !== null && direction?.kind === 'community'
          ? communityLabel(garden, graph, direction.community)
          : resolved.label,
    [garden, graph, direction, resolved],
  );
  const hit = resolved !== null && resolved.ids.length > 0;

  if (facts === null) return <MissingAnalysis />;
  if (graph === null) return null;
  if (kind === 'fileClass' && (target ?? '').trim() === '') {
    return (
      <EmptyState>
        {facts.garden !== undefined
          ? 'Choose a file class to light it up.'
          : 'Choose a file class to show it on the graph.'}
      </EmptyState>
    );
  }
  if (direction === null || !hit || resolved === null) {
    return <EmptyState>{noMatch(facts)}</EmptyState>;
  }
  // A surface with no graph to move offers no action, never a dead button.
  const focusGraph = facts.focusGraph;
  if (focusGraph === undefined) return null;
  return (
    <button
      type="button"
      onClick={() => focusGraph({ direction })}
      className="inline-flex min-h-11 max-w-full items-center self-start rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3.5 py-1.5 text-left text-sm font-medium text-[var(--wb-ink)] [overflow-wrap:anywhere] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-[var(--wb-accent)] focus-visible:outline-offset-2"
    >
      {facts.garden !== undefined ? 'Light up' : 'Show on the graph'}: {label}
    </button>
  );
}
