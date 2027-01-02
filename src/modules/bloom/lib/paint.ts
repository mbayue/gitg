import { formatFileClassLabel, GRAPH_FILE_CLASSES, isGraphFileClass } from '@/modules/graph';
import type { Bloom } from './bloom';
import type { BloomFile } from './files';
import {
  COMMIT_STEPS,
  colorIndex,
  DOCUMENT_COLOR,
  FIRST_HEAT,
  HEAT_STEPS,
  swatch,
  UNKNOWN_COLOR,
} from './palette';
import type { GardenFlower } from './places';

/** What the colour of a petal stands for. */
export type Coloring = 'flower' | 'type' | 'complexity' | 'commits';

/** How a file is different from another commit. */
export type PetalChange = 'new' | 'edited' | 'moved';

/** Files that are different from another commit; `key` names the two commits. */
export interface ChangedPetals {
  readonly key: string;
  readonly changeOf: ReadonlyMap<number, PetalChange>;
}

/** How many commits changed each file; `key` names which commits were counted. */
export interface CommitCounts {
  readonly key: string;
  readonly countOf: (file: number) => number;
}

/** Drawn on a petal, so that its colour is not the only sign. */
export type PetalMark = 'line' | 'dots';

/** Gives every file a colour of its own, whatever flower it is in. */
export interface PetalDye {
  readonly key: string;
  /** Which colour of the palette a file has. */
  readonly indexOf: (file: number) => number;
  readonly markOf?: (file: number) => PetalMark | null;
}

/** A dye that says something about a file. */
export interface Dye extends PetalDye {
  readonly shows: Exclude<Coloring, 'flower'> | 'change';
}

/** Takes the colour out of a flower. */
export const FADED: PetalDye = { key: 'faded', indexOf: () => UNKNOWN_COLOR };

/** One colour on screen, and what it says. */
export interface LegendEntry {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly mark?: PetalMark | null;
  /** How many of the files in sight have it. */
  readonly files: number;
}

/** The colours of the picture, for everything beside it that shows a petal. */
export interface Paint {
  readonly dark: boolean;
  /** `null` when petals have the colours of their flower. */
  readonly dye: Dye | null;
  /** The colour of a file; `undefined` for a seed in the colours of its flower. */
  readonly ofFile: (file: number, dark?: boolean) => string | undefined;
  /** The colour of a flower, or stripes for the files in it. */
  readonly ofFlower: (flower: GardenFlower) => string;
  /**
   * Every colour that files of this `Repository` have, with how many of these
   * files have it. Empty for the colours of flowers, which only tell them apart.
   */
  readonly legendOf: (files: readonly number[]) => readonly LegendEntry[];
}

const TYPE_COLORS: Readonly<Record<(typeof GRAPH_FILE_CLASSES)[number], number>> = {
  entry: 0,
  source: 1,
  test: 6,
  config: 2,
  doc: DOCUMENT_COLOR,
  asset: 4,
  other: UNKNOWN_COLOR,
};

/** The type of a file; what the `Analysis` could not name is `other`. */
const typeOf = ({ fileClass }: BloomFile): keyof typeof TYPE_COLORS =>
  fileClass !== undefined && isGraphFileClass(fileClass) ? fileClass : 'other';

export type FileType = keyof typeof TYPE_COLORS;

/** Every file of these types. */
export function filesOfTypes(bloom: Bloom, types: Iterable<FileType>): ReadonlySet<number> {
  const wanted = new Set<FileType>(types);
  return new Set(
    [...bloom.files.keys()].filter((file) => {
      const entry = bloom.files[file];
      return entry !== undefined && wanted.has(typeOf(entry));
    }),
  );
}

/** The type of a file in words. */
export const typeName = (file: BloomFile): string => formatFileClassLabel(typeOf(file));

function heatOf({ complexity }: BloomFile): number {
  return complexity === undefined ? UNKNOWN_COLOR : heatAt(HEAT_STEPS, complexity);
}

function heatAt(steps: readonly number[], value: number): number {
  return (
    FIRST_HEAT +
    Math.max(
      0,
      steps.findLastIndex((from) => value >= from),
    )
  );
}

const CHANGE_COLORS: Readonly<Record<PetalChange, number>> = { new: 6, edited: 1, moved: 4 };
const CHANGE_MARKS: Readonly<Record<PetalChange, PetalMark | null>> = {
  new: null,
  edited: 'line',
  moved: 'dots',
};

function dyeOfChanges({ key, changeOf }: ChangedPetals): Dye {
  const read = <Value>(from: Readonly<Record<PetalChange, Value>>, file: number): Value | null => {
    const change = changeOf.get(file);
    return change === undefined ? null : from[change];
  };
  return {
    key,
    shows: 'change',
    indexOf: (file) => read(CHANGE_COLORS, file) ?? UNKNOWN_COLOR,
    markOf: (file) => read(CHANGE_MARKS, file),
  };
}

function dyeOfCommits(bloom: Bloom, commits: CommitCounts | null): Dye {
  // Until they are counted, no petal says that nothing changed it.
  const colors = Uint8Array.from(bloom.files, (_, file) =>
    commits === null ? UNKNOWN_COLOR : heatAt(COMMIT_STEPS, commits.countOf(file)),
  );
  return {
    key: commits?.key ?? 'commits',
    shows: 'commits',
    indexOf: (file) => colors[file] ?? UNKNOWN_COLOR,
  };
}

function dyeOf(bloom: Bloom, coloring: Coloring, commits: CommitCounts | null): Dye | null {
  if (coloring === 'flower') return null;
  if (coloring === 'commits') return dyeOfCommits(bloom, commits);
  const colors = Uint8Array.from(bloom.files, (file) =>
    coloring === 'type' ? TYPE_COLORS[typeOf(file)] : heatOf(file),
  );
  return { key: coloring, shows: coloring, indexOf: (file) => colors[file] ?? UNKNOWN_COLOR };
}

type LegendStep = Pick<LegendEntry, 'key' | 'label' | 'mark'> & { readonly index: number };

function stepsOf(steps: readonly number[]): readonly LegendStep[] {
  return steps.map((from, step) => {
    const next = steps[step + 1];
    const last = next === undefined ? from : next - 1;
    return {
      key: String(from),
      label:
        next === undefined
          ? `${from} or more`
          : last === from
            ? String(from)
            : `${from} ${last === from + 1 ? 'or' : 'to'} ${last}`,
      index: FIRST_HEAT + step,
    };
  });
}

/** Every colour in the order it is explained. */
const LEGENDS: Readonly<Record<Dye['shows'], readonly LegendStep[]>> = {
  type: GRAPH_FILE_CLASSES.map((type) => ({
    key: type,
    label: formatFileClassLabel(type),
    index: TYPE_COLORS[type],
  })),
  complexity: [
    ...stepsOf(HEAT_STEPS),
    { key: 'unknown', label: 'Not measured', index: UNKNOWN_COLOR },
  ],
  commits: [
    ...stepsOf(COMMIT_STEPS),
    { key: 'unknown', label: 'Not counted', index: UNKNOWN_COLOR },
  ],
  change: [
    { key: 'new', label: 'New', index: CHANGE_COLORS.new },
    { key: 'edited', label: 'Edited', index: CHANGE_COLORS.edited, mark: CHANGE_MARKS.edited },
    { key: 'moved', label: 'Moved', index: CHANGE_COLORS.moved, mark: CHANGE_MARKS.moved },
    { key: 'same', label: 'Not changed', index: UNKNOWN_COLOR },
  ],
};

function countColors(files: Iterable<number>, dye: Dye): Map<number, number> {
  const counts = new Map<number, number>();
  for (const file of files) {
    const color = dye.indexOf(file);
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  return counts;
}

/**
 * With `changes`, the colours say what is different and `coloring` waits. `commits` are for the
 * colours that count them, and `null` until that is done.
 */
export function paintOf(
  bloom: Bloom,
  coloring: Coloring,
  dark: boolean,
  changes: ChangedPetals | null = null,
  commits: CommitCounts | null = null,
): Paint {
  const dye = changes === null ? dyeOf(bloom, coloring, commits) : dyeOfChanges(changes);
  const used = dye === null ? null : countColors(bloom.files.keys(), dye);
  return {
    dark,
    dye,
    ofFile: (file, isDark = dark) => {
      if (dye !== null) return swatch(dye.indexOf(file), isDark);
      const flower = bloom.flower(bloom.placeOfFile(file));
      const petal = flower.petalOf.get(file);
      return petal && swatch(colorIndex(flower.species, petal.group), isDark);
    },
    ofFlower: (flower) => {
      if (dye === null) return swatch(colorIndex(Math.max(0, flower.species), 0), dark);
      return stripes(countColors(flower.files, dye), flower.files.length, dark);
    },
    legendOf: (files) => {
      if (dye === null) return [];
      const here = countColors(files, dye);
      return LEGENDS[dye.shows].flatMap(({ key, label, index, mark = null }) =>
        used?.has(index) === true
          ? [{ key, label, color: swatch(index, dark), mark, files: here.get(index) ?? 0 }]
          : [],
      );
    },
  };
}

/** Each colour as wide as its share, in the order of the palette. */
function stripes(counts: ReadonlyMap<number, number>, files: number, dark: boolean): string {
  let done = 0;
  const stops = [...counts]
    .sort(([a], [b]) => a - b)
    .map(([color, count]) => {
      const from = done;
      done += (100 * count) / files;
      return `${swatch(color, dark)} ${from.toFixed(1)}% ${done.toFixed(1)}%`;
    });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}
