import { formatFileClassLabel, GRAPH_FILE_CLASSES, isGraphFileClass } from '@/modules/graph';
import type { Bloom } from './bloom';
import type { BloomFile } from './files';
import {
  colorIndex,
  DOCUMENT_COLOR,
  FIRST_HEAT,
  HEAT_STEPS,
  swatch,
  UNKNOWN_COLOR,
} from './palette';
import type { GardenFlower } from './places';

/** What the colour of a petal stands for. */
export type Coloring = 'flower' | 'type' | 'complexity';

/** Gives every file a colour of its own, whatever flower it is in. */
export interface PetalDye {
  readonly key: string;
  /** Which colour of the palette a file has. */
  readonly indexOf: (file: number) => number;
}

/** A dye that says something about a file. */
export interface Dye extends PetalDye {
  readonly key: Exclude<Coloring, 'flower'>;
}

/** Takes the colour out of a flower. */
export const FADED: PetalDye = { key: 'faded', indexOf: () => UNKNOWN_COLOR };

/** One colour on screen, and what it says. */
export interface LegendEntry {
  readonly key: string;
  readonly label: string;
  readonly color: string;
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
  if (complexity === undefined) return UNKNOWN_COLOR;
  const above = HEAT_STEPS.findLastIndex((from) => complexity >= from);
  return FIRST_HEAT + Math.max(0, above);
}

function dyeOf(bloom: Bloom, coloring: Coloring): Dye | null {
  if (coloring === 'flower') return null;
  const colors = Uint8Array.from(bloom.files, (file) =>
    coloring === 'type' ? TYPE_COLORS[typeOf(file)] : heatOf(file),
  );
  return { key: coloring, indexOf: (file) => colors[file] ?? UNKNOWN_COLOR };
}

type LegendStep = Pick<LegendEntry, 'key' | 'label'> & { readonly index: number };

/** Every colour in the order it is explained. */
const LEGENDS: Readonly<Record<Dye['key'], readonly LegendStep[]>> = {
  type: GRAPH_FILE_CLASSES.map((type) => ({
    key: type,
    label: formatFileClassLabel(type),
    index: TYPE_COLORS[type],
  })),
  complexity: [
    ...HEAT_STEPS.map((from, step) => {
      const next = HEAT_STEPS[step + 1];
      return {
        key: String(from),
        label: next === undefined ? `${from} or more` : `${from} to ${next - 1}`,
        index: FIRST_HEAT + step,
      };
    }),
    { key: 'unknown', label: 'Not measured', index: UNKNOWN_COLOR },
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

export function paintOf(bloom: Bloom, coloring: Coloring, dark: boolean): Paint {
  const dye = dyeOf(bloom, coloring);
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
      return LEGENDS[dye.key].flatMap(({ key, label, index }) =>
        used?.has(index) === true
          ? [{ key, label, color: swatch(index, dark), files: here.get(index) ?? 0 }]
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
