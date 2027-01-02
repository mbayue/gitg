import { Select } from '@base-ui/react/select';
import { type CSSProperties, type ReactNode, useCallback, useMemo, useState } from 'react';
import {
  type Bloom,
  type Coloring,
  type Dye,
  type FileType,
  filesOfTypes,
  MAX_PETALS,
  neighboursOf,
  type Paint,
  type PetalMark,
  type Place,
  type Planting,
} from '@/modules/bloom';
import { formatFileClassLabel, GRAPH_FILE_CLASSES } from '@/modules/graph';

const PLANTINGS: Readonly<Record<Planting, string>> = {
  folder: 'A folder',
  package: 'A package',
  community: 'A community',
};

const COLORINGS: Readonly<Record<Coloring, string>> = {
  flower: 'By flower',
  type: 'By file type',
  complexity: 'By complexity',
  commits: 'By commits',
};

const LEGEND_HEADINGS: Readonly<
  Record<
    Dye['shows'] | 'newest',
    {
      readonly label: string;
      readonly title: string;
      readonly scale?: string;
      /** Without it the numbers would be wrong, so a phone shows it too. */
      readonly needsScale?: boolean;
      readonly showCounts: boolean;
    }
  >
> = {
  type: { label: 'File type', title: 'File type', showCounts: true },
  complexity: {
    label: 'Complexity, out of 100',
    title: 'Complexity',
    scale: ', out of 100',
    showCounts: false,
  },
  commits: {
    label: 'Commits in 90 days',
    title: 'Commits',
    scale: ', in 90 days',
    needsScale: true,
    showCounts: false,
  },
  newest: { label: 'Newest commits', title: 'Newest commits', showCounts: false },
  change: { label: 'Changed files', title: 'Files', showCounts: true },
};

function Choice<Value extends string>({
  name,
  label,
  value,
  options,
  onChoose,
}: {
  readonly name: string;
  readonly label: string;
  readonly value: Value;
  readonly options: readonly (readonly [Value, string])[];
  readonly onChoose: (value: Value) => void;
}): ReactNode {
  // Inside the page's own box the list has its type and colours, and stands above the flowers.
  const [page, setPage] = useState<HTMLElement | null>(null);
  const attachPage = useCallback((box: HTMLDivElement | null): void => {
    setPage(box?.closest<HTMLElement>('.bloom') ?? null);
  }, []);
  return (
    <Select.Root
      name={name}
      value={value}
      items={options.map(([option, text]) => ({ value: option, label: text }))}
      onValueChange={(next) => {
        if (next !== null && next !== value) onChoose(next);
      }}
    >
      <div ref={attachPage} className="bloom-choice">
        <Select.Label className="bloom-choice-label">{label}</Select.Label>
        <Select.Trigger className="bloom-choice-open">
          <Select.Value className="min-w-0 truncate" />
          <Select.Icon className="bloom-choice-tip">{null}</Select.Icon>
        </Select.Trigger>
      </div>
      <Select.Portal container={page}>
        <Select.Positioner
          side="top"
          sideOffset={6}
          collisionPadding={12}
          alignItemWithTrigger={false}
          className="bloom-options-place"
        >
          <Select.Popup className="bloom-options">
            <Select.List aria-label={label}>
              {options.map(([option, text]) => (
                <Select.Item key={option} value={option} className="bloom-option">
                  <Select.ItemText>{text}</Select.ItemText>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

/** The types that files of this `Repository` have, in the order of the legend. */
function knownTypes(bloom: Bloom): readonly FileType[] {
  return GRAPH_FILE_CLASSES.filter((type) => filesOfTypes(bloom, [type]).size > 0);
}

/**
 * How the garden is planted and what the colours of its petals mean (Spec #87, ticket #92),
 * next to the flowers that they change.
 */
export function PictureMenus({
  bloom,
  isRoot,
  coloring,
  isComparing,
  onPlant,
  onColor,
}: {
  readonly bloom: Bloom;
  readonly isRoot: boolean;
  readonly coloring: Coloring;
  /** The colours say what is different from another commit, until that ends. */
  readonly isComparing: boolean;
  readonly onPlant: (planting: Planting) => void;
  readonly onColor: (coloring: Coloring) => void;
}): ReactNode {
  const [announcement, setAnnouncement] = useState('');
  const nameOf = (planting: Planting): string =>
    planting === 'folder' && bloom.root.petals <= MAX_PETALS
      ? 'The repository'
      : PLANTINGS[planting];
  const canPlant = isRoot && bloom.plantings.length > 1;
  if (!canPlant && isComparing) return null;
  return (
    <section aria-label="Picture" className="bloom-menus">
      {canPlant && (
        <Choice
          name="plant"
          label="Each flower is"
          value={bloom.planting}
          options={bloom.plantings.map((planting) => [planting, nameOf(planting)] as const)}
          onChoose={(next) => {
            const label =
              next === 'folder' && bloom.root.petals <= MAX_PETALS ? 'repository' : next;
            setAnnouncement(`Planted by ${label}.`);
            onPlant(next);
          }}
        />
      )}
      {!isComparing && (
        <Choice
          name="colorBy"
          label="Petal colours"
          value={coloring}
          options={[
            ['flower', COLORINGS.flower],
            ['type', COLORINGS.type],
            ['complexity', COLORINGS.complexity],
            ['commits', COLORINGS.commits],
          ]}
          onChoose={(next) => {
            setAnnouncement(`Petal colours: ${COLORINGS[next].toLowerCase()}.`);
            onColor(next);
          }}
        />
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}

/** Picks which files stay lit, in the picture and in the list below this. */
export function TypeChoice({
  bloom,
  types,
  onPick,
}: {
  readonly bloom: Bloom;
  /** The only types that stay lit; `null` for all of them. */
  readonly types: ReadonlySet<FileType> | null;
  readonly onPick: (type: FileType | null) => void;
}): ReactNode {
  const known = useMemo(() => knownTypes(bloom), [bloom]);
  // Also for a single type: a link can name one that is not here, and `All types` clears it.
  if (known.length === 0) return null;
  return (
    <fieldset className="bloom-types">
      <legend>Light up</legend>
      <div className="flex flex-wrap gap-1.5">
        {[null, ...known].map((type) => (
          <button
            key={type ?? 'all'}
            type="button"
            className="sum-choice"
            aria-pressed={type === null ? types === null : types?.has(type) === true}
            onClick={() => onPick(type)}
          >
            {type === null ? 'All types' : formatFileClassLabel(type)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const gone = (
  files: number,
): { key: string; label: string; color: string; mark: PetalMark | 'fallen'; files: number } => ({
  key: 'removed',
  label: 'Removed',
  color: 'var(--bloom-fallen)',
  mark: 'fallen',
  files,
});

/** Says what the colours mean, under the flowers, in every view that shows them. */
export function PictureLegend({
  bloom,
  paint,
  place,
  fallen,
  isAlone,
  isCut,
}: {
  readonly bloom: Bloom;
  readonly paint: Paint;
  readonly place: Place;
  /** Files that are gone, on the ground. */
  readonly fallen: number;
  /** Nothing beside the picture names files from anywhere else. */
  readonly isAlone: boolean;
  /** Only the newest commits could be counted. */
  readonly isCut: boolean;
}): ReactNode {
  const entries = useMemo(() => {
    const all = paint.legendOf(place.files);
    if (!isAlone || all.length === 0) return all;
    // The flowers next door are in the picture too.
    const nextDoor =
      place.garden === null && place.parent !== null
        ? neighboursOf(bloom, place, null).flatMap(({ flower }) => flower.files)
        : [];
    const near = paint.legendOf(nextDoor);
    return all.filter(({ files }, index) => files > 0 || (near[index]?.files ?? 0) > 0);
  }, [bloom, paint, place, isAlone]);
  if (paint.dye === null || entries.length + fallen === 0) return null;
  const { shows } = paint.dye;
  const heading = LEGEND_HEADINGS[shows === 'commits' && isCut ? 'newest' : shows];
  return (
    <section aria-label={heading.label} className="bloom-legend">
      <h2>
        {heading.title}
        {heading.scale !== undefined && (
          <span className={heading.needsScale ? undefined : 'bloom-legend-scale'}>
            {heading.scale}
          </span>
        )}
      </h2>
      <ul>
        {[...entries, ...(fallen > 0 ? [gone(fallen)] : [])].map(
          ({ key, label, color, mark, files }) => (
            <li key={key}>
              <span
                aria-hidden="true"
                className="bloom-petal"
                data-mark={mark ?? undefined}
                style={{ '--petal': color } as CSSProperties}
              />
              {label}
              {/* Next to a range, a second number would only confuse. */}
              {heading.showCounts && files > 0 && (
                <span className="bloom-legend-files">
                  {NUMBER_FORMAT.format(files)}
                  <span className="sr-only">{files === 1 ? ' file' : ' files'}</span>
                </span>
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

const NUMBER_FORMAT = new Intl.NumberFormat();
