import type { HistoryState } from '@tanstack/react-router';
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  type RefObject,
  useId,
  useMemo,
  useState,
} from 'react';
import type { AnalysisView } from '@/api/contracts';
import {
  type Bloom,
  type CommitCounts,
  type FoundFiles,
  type GardenFlower,
  linkCount,
  type Neighbour,
  neighboursOf,
  type Paint,
  type Place,
  type Planting,
  typeName,
} from '@/modules/bloom';

/** Rows a list starts with, and how many more each tap adds. */
const FIRST_ROWS = 5;
export const MORE_ROWS = 100;

const NUMBER_FORMAT = new Intl.NumberFormat();

export const count = (value: number, one: string, many = `${one}s`): string =>
  `${NUMBER_FORMAT.format(value)} ${value === 1 ? one : many}`;

/** The list of an open file that stays open on the way to the next file. */
export type BloomTab = NonNullable<HistoryState['bloomTab']> | 'reach';

export interface BloomActions {
  readonly openFile: (file: number, tab?: BloomTab) => void;
  readonly openFlower: (garden: Place, flower: GardenFlower) => void;
  readonly openFolder: (path: string) => void;
  /** Lights up a file's petal while its row or import has the pointer or the focus. */
  readonly pointAt: (file: number | null) => void;
}

export interface Row {
  readonly key: string;
  readonly name: string;
  /** Shown as a tooltip. */
  readonly path?: string;
  /** A second line under the name. */
  readonly under?: string;
  /** The same place for words, which a browser may translate. */
  readonly note?: string;
  readonly value?: string;
  /** How long the bar under the row is, in percent; without this there is none. */
  readonly share?: number | undefined;
  /** The petal at the start; without this there is none. */
  readonly color?: string | undefined;
  /** A file without imports: a seed in the picture, and so here. */
  readonly isSeed?: boolean;
  /** A row without this is only read. */
  readonly onOpen?: () => void;
  readonly onPoint?: (isPointed: boolean) => void;
  /** A second button at the end of the row. */
  readonly action?: { readonly text: string; readonly label: string; readonly onUse: () => void };
}

function RowWords({ row }: { readonly row: Row }): ReactNode {
  return (
    <>
      {'color' in row && (
        <span
          aria-hidden="true"
          className="bloom-petal"
          data-seed={row.isSeed ? '' : undefined}
          style={{ '--petal': row.color } as CSSProperties}
        />
      )}
      <span translate="no" className="bloom-row-name">
        {row.name}
        {row.under !== undefined && (
          <span className="bloom-row-under">
            <PathText text={row.under} />
          </span>
        )}
        {row.note !== undefined && (
          <span translate="yes" className="bloom-row-under">
            {row.note}
          </span>
        )}
      </span>
      {row.value !== undefined && <span className="bloom-row-value">{row.value}</span>}
      {row.share !== undefined && (
        <span aria-hidden="true" className="bloom-row-track">
          <span style={{ width: `${Math.max(2, row.share)}%` }} />
        </span>
      )}
    </>
  );
}

/** A list that starts short. Rows are only worked out when they are shown. */
export function Rows<Item>({
  items,
  rowOf,
  moreLabel,
  first = FIRST_ROWS,
}: {
  readonly items: readonly Item[];
  readonly rowOf: (item: Item) => Row;
  readonly moreLabel: string;
  readonly first?: number;
}): ReactNode {
  const [asked, setAsked] = useState(0);
  // `first` can change after mounting: an answer streams in, or a filter lets more rows through.
  const shown = Math.max(first, asked);
  return (
    <>
      <ul>
        {items.slice(0, shown).map((item) => {
          const row = rowOf(item);
          return (
            <li key={row.key} className={row.action && 'flex items-center'}>
              {row.onOpen === undefined ? (
                <div className="bloom-row" data-still="">
                  <RowWords row={row} />
                </div>
              ) : (
                <button
                  type="button"
                  className="bloom-row"
                  title={row.path}
                  onClick={row.onOpen}
                  onPointerEnter={() => row.onPoint?.(true)}
                  onPointerLeave={() => row.onPoint?.(false)}
                  onFocus={() => row.onPoint?.(true)}
                  onBlur={() => row.onPoint?.(false)}
                >
                  <RowWords row={row} />
                </button>
              )}
              {row.action !== undefined && (
                <button
                  type="button"
                  className="bloom-link bloom-row-action"
                  aria-label={row.action.label}
                  onClick={row.action.onUse}
                >
                  {row.action.text}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {items.length > shown && (
        <button
          type="button"
          className="bloom-link"
          onClick={() => setAsked(shown < MORE_ROWS ? MORE_ROWS : shown + MORE_ROWS)}
        >
          {items.length > MORE_ROWS
            ? `Show more of ${NUMBER_FORMAT.format(items.length)}`
            : moreLabel}
        </button>
      )}
    </>
  );
}

export interface PanelProps {
  readonly bloom: Bloom;
  readonly paint: Paint;
  readonly actions: BloomActions;
}

/** A file's petal or seed, in the colour it has in the picture. */
export function PetalMark({
  bloom,
  file,
  paint,
}: {
  readonly bloom: Bloom;
  readonly file: number;
  readonly paint: Paint;
}): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="bloom-petal"
      data-seed={linkCount(bloom, file) === 0 ? '' : undefined}
      style={{ '--petal': paint.ofFile(file) } as CSSProperties}
    />
  );
}

export function FileRows({
  bloom,
  paint,
  actions,
  files,
  moreLabel,
  first,
  endOf,
  action,
}: PanelProps & {
  readonly files: readonly number[];
  readonly moreLabel: string;
  readonly first?: number;
  /** What a row says at its end, when it is not the number of imports. */
  readonly endOf?: (file: number) => string;
  /** A second button on every row, in place of what it says at its end. */
  readonly action?: {
    readonly text: string;
    readonly label: (name: string) => string;
    readonly onUse: (file: number) => void;
  };
}): ReactNode {
  const rowOf = (file: number): Row => {
    const entry = bloom.files[file];
    const links = linkCount(bloom, file);
    const name = entry?.label ?? '';
    return {
      key: entry?.key ?? String(file),
      name,
      path: entry?.path ?? '',
      ...(action === undefined
        ? { value: endOf?.(file) ?? (links === 0 ? 'no imports' : count(links, 'import')) }
        : {
            action: {
              text: action.text,
              label: action.label(name),
              onUse: () => action.onUse(file),
            },
          }),
      color: paint.ofFile(file),
      isSeed: links === 0,
      onOpen: () => actions.openFile(file),
      onPoint: (isPointed) => actions.pointAt(isPointed ? file : null),
    };
  };
  return <Rows items={files} rowOf={rowOf} moreLabel={moreLabel} {...(first && { first })} />;
}

/** A name or path that wraps after a slash, dot, dash or underscore, not inside a word. */
export function PathText({ text }: { readonly text: string }): ReactNode {
  const pieces = text.split(/(?<=[/._-])/);
  return pieces.map((piece, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one path repeat and never reorder.
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {piece}
    </Fragment>
  ));
}

export function BloomTitle({
  bloom,
  place,
  file,
  gone,
  paint,
  headingRef,
  lead,
  revision,
  change,
  commits,
}: {
  readonly bloom: Bloom;
  readonly place: Place;
  readonly file: number | null;
  /** Path of the open file that only the other commit has. */
  readonly gone: string | null;
  readonly paint: Paint;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  /** Says which branch, tag or commit is open, under the name of the `Repository`. */
  readonly revision: ReactNode;
  /** What matters most about the whole `Repository` now, between its name and the commit. */
  readonly lead: ReactNode;
  /** How the open file is different from the commit it is compared with. */
  readonly change?: string | undefined;
  /** How often the open file changed, once that is known. */
  readonly commits?: number | undefined;
}): ReactNode {
  const entry = file === null ? undefined : bloom.files[file];
  if (gone !== null) {
    const name = gone.slice(gone.lastIndexOf('/') + 1);
    return (
      <div>
        <h1 ref={headingRef} tabIndex={-1} translate="no" className="bloom-title">
          <span
            aria-hidden="true"
            className="bloom-petal"
            data-mark="fallen"
            style={{ '--petal': 'var(--bloom-fallen)' } as CSSProperties}
          />
          <PathText text={name} />
        </h1>
        {gone !== name && (
          <p translate="no" className="bloom-small bloom-path" title={gone}>
            <span className="bloom-path-dir">
              <PathText text={gone} />
            </span>
          </p>
        )}
        <p className="bloom-small font-bold">{change}</p>
      </div>
    );
  }
  const title = entry?.label ?? place.name;
  const under =
    entry !== undefined
      ? entry.path === title
        ? null
        : entry.path
      : place.title === title
        ? null
        : place.title;
  const facts = entry === undefined ? '' : fileFacts(entry, commits);
  const words = <PathText text={title} />;
  if (file !== null) {
    return (
      <div>
        <h1 ref={headingRef} tabIndex={-1} translate="no" className="bloom-title">
          <PetalMark bloom={bloom} file={file} paint={paint} />
          {words}
        </h1>
        <p className="bloom-small bloom-path" title={entry?.path}>
          {under !== null && (
            <span translate="no" className="bloom-path-dir">
              <PathText text={under} />
              {facts !== '' && ', '}
            </span>
          )}
          <span>{facts}</span>
        </p>
        {change !== undefined && <p className="bloom-small font-bold">{change}</p>}
      </div>
    );
  }
  return (
    <div>
      <h1
        ref={headingRef}
        tabIndex={-1}
        translate="no"
        className="bloom-title"
        data-long={title.length > 16 ? '' : undefined}
      >
        {words}
      </h1>
      {under !== null && (
        <p translate="no" className="bloom-small mt-1.5">
          <PathText text={under} />
        </p>
      )}
      {place.parent === null && lead}
      {place.parent === null && revision}
    </div>
  );
}

/** Says in words what the colours can say, whichever of them are on. */
function fileFacts(entry: Bloom['files'][number], commits: number | undefined): string {
  const { lines, complexity } = entry;
  const facts = [
    lines === undefined ? null : count(lines, 'line'),
    lines === undefined ? typeName(entry) : typeName(entry).toLowerCase(),
    complexity === undefined ? 'complexity not measured' : `complexity ${complexity} of 100`,
    commits === undefined ? null : `${count(commits, 'commit')} in 90 days`,
  ].filter((fact) => fact !== null);
  return facts.join(', ');
}

const FLOWER_IS: Readonly<Record<Planting, string>> = {
  folder: 'Each flower is a folder.',
  package: 'Each flower is a package.',
  community: 'Each flower is a community: files that import each other more than the rest.',
};

function placeSentence(bloom: Bloom, place: Place, packages: number): string {
  const files = count(place.files.length, 'file');
  const root = place.parent === null;
  if (place.garden !== null) {
    const flowers = place.garden.flowers.length;
    if (!root) return `${files}, too many for one flower, so they grow as ${flowers}.`;
    const inPackages = packages > 1 ? ` in ${count(packages, 'package')}` : '';
    const isGrouped =
      bloom.planting !== 'folder' ||
      place.garden.flowers.some((flower) => flower.folderPath !== null);
    return `${files}${inPackages}, grown as ${flowers} flowers. ${
      isGrouped ? FLOWER_IS[bloom.planting] : 'They stand in alphabetical order.'
    }`;
  }
  const inside = bloom.flower(place).petals.reduce((sum, petal) => sum + petal.imports.length, 0);
  const all = place.files.reduce((sum, file) => sum + linkCount(bloom, file), 0);
  const outside = all - inside * 2;
  if (root) {
    return inside === 0
      ? `${files}, and none imports another.`
      : `${files}, tied together by ${count(inside, 'import')}.`;
  }
  const outer = outside === 0 ? 'none' : NUMBER_FORMAT.format(outside);
  return inside === 0
    ? `${files} that do not import each other. ${count(outside, 'import')} to and from other flowers.`
    : `${files} with ${count(inside, 'import')} between them, and ${outer} to and from other flowers.`;
}

/** What a petal and a seed stand for, leaving out what this picture does not have. */
function legend(place: Place, seeds: number): string {
  if (place.petals === 0) return 'Each seed is a file without imports.';
  const petals = 'Each petal is a file, longer when it has more lines.';
  if (seeds === 0) return petals;
  if (seeds === 1) return `${petals} The seed in the middle is a file without imports.`;
  return `${petals} The ${NUMBER_FORMAT.format(seeds)} seeds in the middle are files without imports.`;
}

function litSentence(files: number, flowers: number | null): string {
  if (files === 0) return 'No files of this type here.';
  const lit = `${count(files, 'file')} lit up`;
  return flowers === null ? `${lit}.` : `${lit}, in ${count(flowers, 'flower')}.`;
}

/** What a place holds: its flowers, or its files. */
export function PlacePanel({
  bloom,
  place,
  view,
  paint,
  actions,
  reachCount,
  onOpenReach,
  choices,
  commits,
  commitsOf,
  history,
  only,
}: PanelProps & {
  readonly place: Place;
  /** Where a person chooses which files are lit up. */
  readonly choices: ReactNode;
  /** How often each file changed, while the colours say so. */
  readonly commits: CommitCounts | null;
  /** The same in words. */
  readonly commitsOf: ((file: number) => string) | null;
  /** What is said about the commits, above everything else. */
  readonly history: ReactNode;
  /** The files that are lit up; `null` when all of them are. */
  readonly only: ReadonlySet<number> | null;
  readonly view: AnalysisView;
  /** Files a change in this folder can reach; `null` when the place is no single folder. */
  readonly reachCount: number | null;
  readonly onOpenReach: () => void;
}): ReactNode {
  const root = place.parent === null;
  const sorted = useMemo(
    () =>
      place.garden === null
        ? place.files
            .filter((file) => only === null || only.has(file))
            .sort(
              (a, b) =>
                (commits === null ? 0 : commits.countOf(b) - commits.countOf(a)) ||
                linkCount(bloom, b) - linkCount(bloom, a) ||
                a - b,
            )
        : [],
    [bloom, place, only, commits],
  );
  const litIn = useMemo(() => {
    const flowers = place.garden?.flowers ?? [];
    if (only === null) return null;
    return new Map(
      flowers.map((flower) => [flower, flower.files.filter((file) => only.has(file)).length]),
    );
  }, [place, only]);
  const flowers = (place.garden?.flowers ?? []).filter((flower) => litIn?.get(flower) !== 0);
  if (litIn !== null) {
    flowers.sort((a, b) => (litIn.get(b) ?? 0) - (litIn.get(a) ?? 0) || a.index - b.index);
  }
  const flowerRow = (flower: GardenFlower): Row => ({
    key: String(flower.index),
    name: flower.name,
    path: flower.title,
    value: count(litIn?.get(flower) ?? flower.files.length, 'file'),
    color: paint.ofFlower(flower),
    onOpen: () => actions.openFlower(place, flower),
  });
  const busiest = useMemo(() => {
    if (!root) return null;
    let bestFile: number | null = null;
    let bestLinks = 0;
    for (const file of bloom.root.files) {
      const links = linkCount(bloom, file);
      if (links > bestLinks) {
        bestLinks = links;
        bestFile = file;
      }
    }
    return bestFile;
  }, [bloom, root]);
  const seeds = place.garden === null ? bloom.flower(place).seeds.length : 0;

  if (place.files.length === 0) {
    return <p className="bloom-lead">There are no files to show in this analysis.</p>;
  }
  return (
    <>
      {choices}
      {history}
      <p className={history === null ? 'bloom-lead' : undefined}>
        {placeSentence(bloom, place, view.packages?.length ?? 0)}
        {root && busiest !== null && (
          <>
            {' '}
            <button
              type="button"
              translate="no"
              className="bloom-inline"
              onClick={() => actions.openFile(busiest)}
            >
              {bloom.files[busiest]?.label}
            </button>{' '}
            is the busiest file.
          </>
        )}
      </p>
      <p>{legend(place, seeds)}</p>
      {reachCount !== null && (
        <button type="button" className="bloom-link -my-3 self-start" onClick={onOpenReach}>
          Blast radius: {count(reachCount, 'other file')}
        </button>
      )}
      {root && view.truncated && (
        <p>This repository is over the limit for one analysis, so some files are missing here.</p>
      )}
      {only !== null && (
        <p role="status" className="font-bold">
          {litSentence(
            place.files.filter((file) => only.has(file)).length,
            place.garden === null ? null : flowers.length,
          )}
        </p>
      )}
      <section aria-label={place.garden === null ? 'Files' : 'Flowers'}>
        {/* Otherwise it would seem to belong to the complex files above. */}
        {commitsOf !== null && sorted.length + flowers.length > 0 && (
          <h2 className="bloom-heading">{place.garden === null ? 'Files' : 'Flowers'}</h2>
        )}
        {place.garden === null ? (
          <FileRows
            {...{ bloom, paint, actions }}
            files={sorted}
            {...(commitsOf !== null && { endOf: commitsOf })}
            moreLabel={`List all ${count(sorted.length, 'file')}`}
          />
        ) : (
          <Rows
            items={flowers}
            rowOf={flowerRow}
            moreLabel={`List all ${count(flowers.length, 'flower')}`}
          />
        )}
      </section>
      <ConnectedFlowers {...{ bloom, paint, actions, place }} />
    </>
  );
}

/** The flowers next door, which the picture shows at its edge. */
export function ConnectedFlowers({
  bloom,
  paint,
  actions,
  place,
}: PanelProps & { readonly place: Place }): ReactNode {
  const neighbours = useMemo(
    () => (place.garden === null && place.parent !== null ? neighboursOf(bloom, place, null) : []),
    [bloom, place],
  );
  const neighboursId = useId();
  const neighbourRow = (neighbour: Neighbour): Row => ({
    key: `${neighbour.garden.trail.join('.')}:${neighbour.flower.index}`,
    name: neighbour.flower.name,
    path: neighbour.flower.title,
    value: count(neighbour.incoming + neighbour.outgoing, 'import'),
    color: paint.ofFlower(neighbour.flower),
    onOpen: () => actions.openFlower(neighbour.garden, neighbour.flower),
  });
  if (neighbours.length === 0) return null;
  return (
    <section aria-labelledby={neighboursId}>
      <h2 id={neighboursId} className="bloom-heading">
        Connected flowers
      </h2>
      <Rows
        items={neighbours}
        rowOf={neighbourRow}
        moreLabel={`List all ${count(neighbours.length, 'flower')}`}
      />
    </section>
  );
}

/** One tab of an open file: the files that import it, or the ones it imports. */
export function FileLinks({
  files,
  none,
  ...panel
}: PanelProps & {
  readonly files: readonly number[];
  /** Said instead of an empty list. */
  readonly none: string;
}): ReactNode {
  if (files.length === 0) return <p>{none}</p>;
  return <FileRows {...panel} files={files} first={MORE_ROWS} moreLabel="Show more" />;
}

/** Files and folders that match the find box. */
export function FoundPanel({
  query,
  bloom,
  found,
  paint,
  actions,
  commitsOf,
}: PanelProps & {
  readonly query: string;
  readonly found: FoundFiles;
  /** How often a file changed, in words, while the colours say so. */
  readonly commitsOf: ((file: number) => string) | null;
}): ReactNode {
  const { files, folders } = found;
  const folderRow = (folder: FoundFiles['folders'][number]): Row => ({
    key: folder.path,
    name: `${folder.path}/`,
    value: count(folder.files, 'file'),
    color: 'var(--bloom-leaf)',
    onOpen: () => actions.openFolder(folder.path),
  });
  return (
    <>
      <p role="status" className="font-bold">
        {files.length === 0
          ? 'No file or folder matches.'
          : `${count(files.length, 'file matches', 'files match')}${
              folders.length === 0 ? '' : `, and ${count(folders.length, 'folder')}`
            }`}
      </p>
      {files.length > 0 && (
        <section aria-label="Matching files">
          <FileRows
            key={query}
            {...{ bloom, paint, actions }}
            files={files}
            {...(commitsOf !== null && { endOf: commitsOf })}
            moreLabel={`Show all ${count(files.length, 'file')}`}
          />
        </section>
      )}
      {folders.length > 0 && (
        <section aria-label="Matching folders">
          <Rows
            key={query}
            items={folders}
            rowOf={folderRow}
            moreLabel={`Show all ${count(folders.length, 'folder')}`}
          />
        </section>
      )}
    </>
  );
}
