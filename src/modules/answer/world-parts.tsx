import type { ReactNode } from 'react';
import type { WorldBridge, WorldIsland, WorldView } from '@/api/contracts';
import { limitRows, useAnswerFacts } from './facts';
import { EmptyState, MissingAnalysis, TruncationNote } from './parts';
import {
  findIsland,
  islandQuestionKind,
  type QuestionKind,
  questionFor,
} from './question-template';
import { CountNote } from './tables';

/**
 * The World cards: `IslandTable` and `BridgeTable` read the `World` the answer
 * is staged on through {@link useAnswerFacts}, never from the model (ADR 0009).
 * A missing World, an empty result and a capped projection each say so in
 * words, and no table hides rows silently.
 */

/** The smallest row window a bridge list uses; the card scrolls further. */
const BRIDGE_ROW_LIMIT = 10;

/**
 * The card is narrow (a third of a desktop, the bottom third of a phone), so a
 * count column keeps its own width and the label columns take the rest; a
 * label breaks between words, never inside one, unless it is wider than the
 * whole card on its own.
 */
function WorldHead({
  children,
  numeric = false,
}: {
  readonly children: ReactNode;
  readonly numeric?: boolean;
}): ReactNode {
  return (
    <th
      scope="col"
      className={`border-[var(--card-line)] border-b py-2 pr-3 font-medium first:pl-0 last:pr-0 ${
        numeric ? 'w-0 whitespace-nowrap text-right' : ''
      }`}
    >
      {children}
    </th>
  );
}

function WorldCell({
  children,
  numeric = false,
  strong = false,
}: {
  readonly children: ReactNode;
  readonly numeric?: boolean;
  readonly strong?: boolean;
}): ReactNode {
  return (
    <td
      className={`border-[var(--card-line)] border-b py-2 pr-3 text-sm first:pl-0 last:pr-0 ${
        numeric ? 'w-0 whitespace-nowrap text-right tabular-nums' : 'break-words [hyphens:none]'
      } ${strong ? 'font-semibold' : ''}`}
    >
      {children}
    </td>
  );
}

/**
 * The World-level cap: the projection merges the smallest Islands so a World
 * never has more than twelve. The card says that instead of quietly omitting.
 */
function WorldCapNote({ world }: { readonly world: WorldView }): ReactNode {
  if (!world.truncated) return null;
  return (
    <p className="text-[var(--card-muted)] text-xs">
      This repository has more islands than gitg draws, so the smallest were merged into everything
      else.
    </p>
  );
}

/** The heading a single-Island table announces to assistive tech. */
function TableCaption({ children }: { readonly children: string }): ReactNode {
  return <caption className="sr-only">{children}</caption>;
}

/**
 * A World table row that asks a fixed template. gitg writes the program from
 * the World, so a row tap is instant; the whole row is the target and works
 * from the keyboard too.
 */
function WorldAskRow({
  question,
  islandKey,
  kind,
  children,
}: {
  readonly question: string;
  readonly islandKey: string;
  readonly kind: QuestionKind;
  readonly children: ReactNode;
}): ReactNode {
  const facts = useAnswerFacts();
  const ask = (): void => {
    if (facts === null) return;
    if (facts.askTemplate !== undefined) {
      facts.askTemplate({ kind, islandKey });
      return;
    }
    facts.ask(question);
  };
  return (
    <tr
      tabIndex={0}
      aria-label={`Ask: ${question}`}
      onClick={ask}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          ask();
        }
      }}
      className="cursor-pointer border-[var(--card-line)] border-b align-top transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--accent-soft)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:-outline-offset-2"
    >
      {children}
    </tr>
  );
}

/** The label and template an Island row or an Island tap asks. */
function islandAsk(island: WorldIsland): { question: string; kind: QuestionKind } {
  const kind = islandQuestionKind(island);
  return { question: questionFor(kind, island.label), kind };
}

/** `IslandTable` — every Island with its file count, or one Island's sub-folders. */
export function IslandTableView({
  island,
  limit,
}: {
  readonly island?: string | null | undefined;
  readonly limit?: number | null | undefined;
}): ReactNode {
  const facts = useAnswerFacts();
  if (facts === null) return <MissingAnalysis />;
  const world = facts.world;
  if (world === null) return <EmptyState>This answer is not staged on a World.</EmptyState>;

  if (island !== undefined && island !== null) {
    const found = findIsland(world, island);
    if (found === undefined) return <EmptyState>That island is not in this world.</EmptyState>;
    if (found.subfolders.length === 0) {
      return <EmptyState>{found.label} has no sub-folders to show.</EmptyState>;
    }
    return (
      <section aria-label={`Sub-folders of ${found.label}`} className="flex flex-col gap-2">
        <TruncationNote view={facts.view} />
        <CountNote
          shown={found.subfolders.length}
          total={found.subfolders.length}
          noun="largest sub-folders"
          singular="largest sub-folder"
        />
        <table className="w-full border-collapse text-left">
          <TableCaption>{`Largest sub-folders of ${found.label}`}</TableCaption>
          <thead>
            <tr className="text-[var(--card-muted)]">
              <WorldHead>Folder</WorldHead>
              <WorldHead numeric>Files</WorldHead>
            </tr>
          </thead>
          <tbody>
            {found.subfolders.map((folder) => (
              <tr key={folder.path}>
                <WorldCell strong>{folder.label}</WorldCell>
                <WorldCell numeric>{folder.files.toLocaleString()}</WorldCell>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  if (world.islands.length === 0) return <EmptyState>This world has no islands.</EmptyState>;

  const window = limitRows(world.islands, limit ?? world.islands.length);
  return (
    <section aria-label="Islands" className="flex flex-col gap-2">
      <TruncationNote view={facts.view} />
      <WorldCapNote world={world} />
      <CountNote shown={window.rows.length} total={window.total} noun="islands" singular="island" />
      <table className="w-full border-collapse text-left">
        <TableCaption>Islands and their file counts</TableCaption>
        <thead>
          <tr className="text-[var(--card-muted)]">
            <WorldHead>Island</WorldHead>
            <WorldHead numeric>Files</WorldHead>
          </tr>
        </thead>
        <tbody>
          {window.rows.map((entry) => {
            const ask = islandAsk(entry);
            return (
              <WorldAskRow key={entry.key} islandKey={entry.key} {...ask}>
                <WorldCell strong>{entry.label}</WorldCell>
                <WorldCell numeric>{entry.files.toLocaleString()}</WorldCell>
              </WorldAskRow>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** `BridgeTable` — the Islands joined to one Island, or every bridge. */
export function BridgeTableView({
  island,
  direction,
}: {
  readonly island?: string | null | undefined;
  readonly direction?: 'in' | 'out' | 'both' | null | undefined;
}): ReactNode {
  const facts = useAnswerFacts();
  if (facts === null) return <MissingAnalysis />;
  const world = facts.world;
  if (world === null) return <EmptyState>This answer is not staged on a World.</EmptyState>;

  const side = direction ?? 'both';
  let bridges: readonly WorldBridge[] = world.bridges;
  let named: string | undefined;
  let namedKey: string | undefined;
  if (island !== undefined && island !== null) {
    const found = findIsland(world, island);
    if (found === undefined) return <EmptyState>That island is not in this world.</EmptyState>;
    named = found.label;
    namedKey = found.key;
    bridges = bridges.filter(
      (bridge) =>
        ((side === 'both' || side === 'in') && bridge.to === found.key) ||
        ((side === 'both' || side === 'out') && bridge.from === found.key),
    );
  }

  if (bridges.length === 0) {
    return (
      <EmptyState>
        {named === undefined ? 'No bridges join these islands.' : 'No bridges connect this island.'}
      </EmptyState>
    );
  }

  // A folder World weights a bridge by imports, so the heaviest floats first; a
  // package World holds one bridge per dependency pair, ordered by name.
  const ordered = [...bridges].sort((left, right) =>
    world.level === 'folders'
      ? right.weight - left.weight ||
        left.from.localeCompare(right.from) ||
        left.to.localeCompare(right.to)
      : left.from.localeCompare(right.from) || left.to.localeCompare(right.to),
  );
  const showWeight = world.level === 'folders';
  const window = limitRows(ordered, BRIDGE_ROW_LIMIT);
  const labels = new Map(world.islands.map((entry) => [entry.key, entry.label]));
  const noun = named !== undefined && world.level === 'packages' ? 'packages' : 'bridges';
  // A list filtered by one Island repeats that Island in every row. Drop that
  // repeated side and keep the column that varies; an unfiltered list keeps
  // both, because a shared target there is a fact.
  const dropTo = namedKey !== undefined && window.rows.every((bridge) => bridge.to === namedKey);
  const dropFrom =
    namedKey !== undefined && window.rows.every((bridge) => bridge.from === namedKey);
  const showTo = !dropTo;
  const showFrom = !dropFrom || !showTo;
  const fromHeading = dropTo ? 'Island' : 'From';
  const toHeading = dropFrom ? 'Island' : 'To';

  return (
    <section
      aria-label={named === undefined ? 'Bridges' : `Bridges of ${named}`}
      className="flex flex-col gap-2"
    >
      <TruncationNote view={facts.view} />
      <WorldCapNote world={world} />
      <CountNote
        shown={window.rows.length}
        total={window.total}
        noun={noun}
        singular={noun === 'packages' ? 'package' : 'bridge'}
      />
      <table className="w-full border-collapse text-left">
        <TableCaption>
          {named === undefined ? 'Bridges between islands' : `Islands joined to ${named}`}
        </TableCaption>
        <thead>
          <tr className="text-[var(--card-muted)]">
            {showFrom ? <WorldHead>{fromHeading}</WorldHead> : null}
            {showTo ? <WorldHead>{toHeading}</WorldHead> : null}
            {showWeight ? <WorldHead numeric>Imports</WorldHead> : null}
          </tr>
        </thead>
        <tbody>
          {window.rows.map((bridge) => {
            const fromLabel = labels.get(bridge.from) ?? bridge.from;
            const toLabel = labels.get(bridge.to) ?? bridge.to;
            // The row asks about the Island that varies in this list, so two
            // rows never ask the same question.
            const tapKey = showFrom ? bridge.from : bridge.to;
            const tapLabel = showFrom ? fromLabel : toLabel;
            return (
              <WorldAskRow
                key={`${bridge.from}\u0000${bridge.to}`}
                islandKey={tapKey}
                kind="dependencies"
                question={questionFor('dependencies', tapLabel)}
              >
                {showFrom ? <WorldCell strong>{fromLabel}</WorldCell> : null}
                {showTo ? <WorldCell strong={!showFrom}>{toLabel}</WorldCell> : null}
                {showWeight ? (
                  <WorldCell numeric>{bridge.weight.toLocaleString()}</WorldCell>
                ) : null}
              </WorldAskRow>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
