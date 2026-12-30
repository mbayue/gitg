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
import { shortSha } from '@/modules/analysis';
import {
  type Bloom,
  type FoundFiles,
  flowerColor,
  type GardenFlower,
  isPetal,
  linkCount,
  linksOf,
  type Neighbour,
  neighboursOf,
  type Place,
  petalColor,
} from '@/modules/bloom';
import { formatFileClassLabel, isGraphFileClass } from '@/modules/graph';

/** Rows a list starts with, and how many more each tap adds. */
const FIRST_ROWS = 5;
const MORE_ROWS = 100;

const NUMBER_FORMAT = new Intl.NumberFormat();

const count = (value: number, one: string, many = `${one}s`): string =>
  `${NUMBER_FORMAT.format(value)} ${value === 1 ? one : many}`;

export interface BloomActions {
  readonly openFile: (file: number) => void;
  readonly openFlower: (garden: Place, flower: GardenFlower) => void;
  readonly openFolder: (path: string) => void;
}

interface Row {
  readonly key: string;
  readonly name: string;
  /** Shown as a tooltip. */
  readonly path?: string;
  readonly value?: string;
  readonly color: string | undefined;
  readonly onOpen: () => void;
}

/** A list that starts short. Rows are only worked out when they are shown. */
function Rows<Item>({
  items,
  rowOf,
  moreLabel,
}: {
  readonly items: readonly Item[];
  readonly rowOf: (item: Item) => Row;
  readonly moreLabel: string;
}): ReactNode {
  const [shown, setShown] = useState(FIRST_ROWS);
  return (
    <>
      <ul>
        {items.slice(0, shown).map((item) => {
          const row = rowOf(item);
          return (
            <li key={row.key}>
              <button type="button" className="bloom-row" title={row.path} onClick={row.onOpen}>
                <span
                  aria-hidden="true"
                  className="bloom-petal"
                  style={{ '--petal': row.color } as CSSProperties}
                />
                <span translate="no" className="bloom-row-name">
                  {row.name}
                </span>
                {row.value !== undefined && <span className="bloom-row-value">{row.value}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {items.length > shown && (
        <button
          type="button"
          className="bloom-link"
          onClick={() =>
            setShown((current) => (current === FIRST_ROWS ? MORE_ROWS : current + MORE_ROWS))
          }
        >
          {items.length > MORE_ROWS
            ? `Show more of ${NUMBER_FORMAT.format(items.length)}`
            : moreLabel}
        </button>
      )}
    </>
  );
}

interface PanelProps {
  readonly bloom: Bloom;
  readonly dark: boolean;
  readonly actions: BloomActions;
}

function FileRows({
  bloom,
  dark,
  actions,
  files,
  moreLabel,
}: PanelProps & {
  readonly files: readonly number[];
  readonly moreLabel: string;
}): ReactNode {
  const rowOf = (file: number): Row => {
    const entry = bloom.files[file];
    const flower = bloom.flower(bloom.placeOfFile(file));
    const petal = flower.petalOf.get(file);
    const links = linkCount(bloom, file);
    return {
      key: entry?.key ?? String(file),
      name: entry?.label ?? '',
      path: entry?.path ?? '',
      value: links === 0 ? 'seed' : count(links, 'import'),
      color: petal === undefined ? undefined : petalColor(flower, petal, dark),
      onOpen: () => actions.openFile(file),
    };
  };
  return <Rows items={files} rowOf={rowOf} moreLabel={moreLabel} />;
}

/** A name or path that wraps after a slash, dot, dash or underscore, not inside a word. */
function PathText({ text }: { readonly text: string }): ReactNode {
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
  view,
  headingRef,
}: {
  readonly bloom: Bloom;
  readonly place: Place;
  readonly file: number | null;
  readonly view: AnalysisView;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}): ReactNode {
  const entry = file === null ? undefined : bloom.files[file];
  const title = entry?.label ?? place.name;
  const under =
    entry !== undefined
      ? entry.path === title
        ? null
        : entry.path
      : place.title === title
        ? null
        : place.title;
  const facts = entry === undefined ? '' : fileFacts(entry);
  return (
    <div>
      <h1
        ref={headingRef}
        tabIndex={-1}
        translate="no"
        className="bloom-title"
        data-long={title.length > 16 ? '' : undefined}
      >
        <PathText text={title} />
      </h1>
      {under !== null && (
        <p translate="no" className="bloom-small mt-1.5">
          <PathText text={under} />
        </p>
      )}
      {place.parent === null && entry === undefined && (
        <p className="bloom-small mt-1.5">
          <span translate="no">{view.ref}</span> at commit{' '}
          <span translate="no" className="bloom-code">
            {shortSha(view.commitSha)}
          </span>
        </p>
      )}
      {facts !== '' && <p className="bloom-small">{facts}</p>}
    </div>
  );
}

function fileFacts(entry: Bloom['files'][number]): string {
  const { lines, fileClass } = entry;
  const facts = [
    lines === undefined ? null : count(lines, 'line'),
    fileClass !== undefined && isGraphFileClass(fileClass) ? formatFileClassLabel(fileClass) : null,
  ].filter((fact) => fact !== null);
  return facts.join(' · ');
}

function placeSentence(bloom: Bloom, place: Place, packages: number): string {
  const files = count(place.files.length, 'file');
  const root = place.parent === null;
  if (place.garden !== null) {
    const flowers = place.garden.flowers.length;
    if (!root) return `${files}, too many for one flower, so they grow as ${flowers}.`;
    const inPackages = packages > 1 ? ` in ${count(packages, 'package')}` : '';
    const byFolder = place.garden.flowers.some((flower) => flower.folderPath !== null);
    return `${files}${inPackages}, grown as ${flowers} flowers. ${
      byFolder ? 'Each flower is a folder.' : 'They stand in alphabetical order.'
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

/** What a place holds: its flowers, or its files. */
export function PlacePanel({
  bloom,
  place,
  view,
  dark,
  actions,
}: PanelProps & {
  readonly place: Place;
  readonly view: AnalysisView;
}): ReactNode {
  const root = place.parent === null;
  const sorted = useMemo(
    () =>
      place.garden === null
        ? [...place.files].sort((a, b) => linkCount(bloom, b) - linkCount(bloom, a) || a - b)
        : [],
    [bloom, place],
  );
  const flowers = place.garden?.flowers ?? [];
  const flowerRow = (flower: GardenFlower): Row => ({
    key: String(flower.index),
    name: flower.name,
    path: flower.title,
    value: count(flower.files.length, 'file'),
    color: flowerColor(flower.species, dark),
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
  const neighbours = useMemo(
    () => (place.garden === null && !root ? neighboursOf(bloom, place, null) : []),
    [bloom, place, root],
  );
  const neighboursId = useId();
  const neighbourRow = (neighbour: Neighbour): Row => ({
    key: `${neighbour.garden.trail.join('.')}:${neighbour.flower.index}`,
    name: neighbour.flower.name,
    path: neighbour.flower.title,
    value: count(neighbour.incoming + neighbour.outgoing, 'import'),
    color: flowerColor(neighbour.flower.species, dark),
    onOpen: () => actions.openFlower(neighbour.garden, neighbour.flower),
  });

  if (place.files.length === 0) {
    return <p className="bloom-lead">There are no files to show in this analysis.</p>;
  }
  return (
    <>
      <p className="bloom-lead">
        {placeSentence(bloom, place, view.packages?.length ?? 0)}
        {root && busiest !== null && (
          <>
            {' '}
            The busiest file is{' '}
            <button
              type="button"
              translate="no"
              className="bloom-inline"
              onClick={() => actions.openFile(busiest)}
            >
              {bloom.files[busiest]?.label}
            </button>
            .
          </>
        )}
      </p>
      <p>{legend(place, seeds)}</p>
      {root && view.truncated && (
        <p>This repository is over the limit for one analysis, so some files are missing here.</p>
      )}
      <section aria-label={place.garden === null ? 'Files' : 'Flowers'}>
        {place.garden === null ? (
          <FileRows
            {...{ bloom, dark, actions }}
            files={sorted}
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
      {neighbours.length > 0 && (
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
      )}
    </>
  );
}

/** The open file: which files import it, and which it imports. */
export function FilePanel({
  bloom,
  file,
  dark,
  actions,
}: PanelProps & {
  readonly file: number;
}): ReactNode {
  const links = useMemo(() => linksOf(bloom, file), [bloom, file]);
  if (!isPetal(bloom, file)) {
    return (
      <p className="bloom-lead">
        No file imports it and it imports no other file here, so it is a seed in the middle of its
        flower.
      </p>
    );
  }
  return (
    <>
      <LinkSection
        heading={
          links.importedBy.length === 0
            ? 'No file imports it'
            : `${count(links.importedBy.length, 'file imports', 'files import')} it`
        }
        color="var(--bloom-in)"
        {...{ bloom, dark, actions }}
        files={links.importedBy}
      />
      <LinkSection
        heading={
          links.imports.length === 0
            ? 'It imports no other file here'
            : `It imports ${count(links.imports.length, 'file')}`
        }
        color="var(--bloom-out)"
        {...{ bloom, dark, actions }}
        files={links.imports}
      />
    </>
  );
}

function LinkSection({
  heading,
  color,
  files,
  ...panel
}: PanelProps & {
  readonly heading: string;
  /** The colour of these imports in the picture. */
  readonly color: string;
  readonly files: readonly number[];
}): ReactNode {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="bloom-heading">
        {files.length > 0 && (
          <span aria-hidden="true" className="h-1 w-6 rounded-full" style={{ background: color }} />
        )}
        {heading}
      </h2>
      {files.length > 0 && (
        <FileRows {...panel} files={files} moreLabel={`Show all ${files.length}`} />
      )}
    </section>
  );
}

/** Files and folders that match the find box. */
export function FoundPanel({
  query,
  bloom,
  found,
  dark,
  actions,
}: PanelProps & {
  readonly query: string;
  readonly found: FoundFiles;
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
            {...{ bloom, dark, actions }}
            files={files}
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
