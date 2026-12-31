import { type BloomFiles, byText, isConnected } from './files';
import type { GardenFlower, Place } from './places';

export const TAU = Math.PI * 2;

/** Longest petal, as lines of code. Anything longer is drawn the same length. */
const FULL_LENGTH_LINES = 2400;

export interface Petal {
  readonly index: number;
  readonly file: number;
  readonly group: number;
  /** Radians, before the flower's own turn. */
  readonly angle: number;
  /** 0 to 1, from lines of code. */
  readonly length: number;
  readonly imports: readonly Petal[];
  readonly importedBy: readonly Petal[];
}

/** Petals from the same folder stand together in one colour. */
export interface PetalGroup {
  readonly name: string;
  readonly count: number;
  readonly middle: number;
  readonly longest: number;
}

export interface Flower {
  readonly petals: readonly Petal[];
  /** Longest first, so short petals are drawn on top. */
  readonly drawOrder: readonly Petal[];
  /** Files without imports. */
  readonly seeds: readonly number[];
  readonly seedOf: ReadonlyMap<number, number>;
  readonly groups: readonly PetalGroup[];
  readonly petalOf: ReadonlyMap<number, Petal>;
  /** Radians one petal takes. */
  readonly step: number;
  readonly species: number;
}

interface Group {
  readonly depth: number;
  readonly path: string;
  /** Files directly in `path` (cannot be split further). */
  readonly direct: boolean;
  readonly files: readonly number[];
  readonly settled: boolean;
}

const OTHER_FOLDERS = 'other folders';

/** Longer with every line, but slower and slower, so one huge file does not flatten the rest. */
function lengthOf(lines: number): number {
  const safe = Number.isFinite(lines) ? Math.max(0, lines) : 0;
  const share = Math.log2(1 + safe / 25) / Math.log2(1 + FULL_LENGTH_LINES / 25);
  return 0.2 + 0.8 * Math.min(1, share) ** 1.25;
}

function maxNumber(values: Iterable<number>): number {
  let highest = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value > highest) highest = value;
  }
  return highest;
}

/**
 * Groups files by folder: the largest groups are split one level deeper until
 * no group dominates, and groups too small to see are gathered together.
 */
function groupFiles(source: BloomFiles, files: readonly number[], base: string): Group[] {
  const prefix = base === '' ? '' : `${base}/`;
  const bucketOf = (file: number, depth: number): { path: string; direct: boolean } => {
    const path = source.files[file]?.path ?? '';
    const parts = (path.startsWith(prefix) ? path.slice(prefix.length) : path).split('/');
    if (parts.length > depth + 1)
      return { path: parts.slice(0, depth + 1).join('/'), direct: false };
    return { path: parts.length > 1 ? parts.slice(0, -1).join('/') : '', direct: true };
  };
  const tooSmall = Math.max(3, files.length * 0.022);
  let groups: Group[] = [{ depth: -1, path: '', direct: false, files, settled: false }];
  for (let turn = 0; turn < 40; turn += 1) {
    const [largest] = groups
      .filter((g) => !g.settled && (g.depth < 0 || g.files.length > files.length * 0.2))
      .sort((a, b) => b.files.length - a.files.length);
    if (largest === undefined) break;
    if (largest.depth >= 0 && groups.filter((g) => g.files.length >= tooSmall).length > 10) break;
    const split = new Map<string, { path: string; direct: boolean; members: number[] }>();
    for (const file of largest.files) {
      const bucket = bucketOf(file, largest.depth + 1);
      const key = `${bucket.direct ? '1' : '0'}:${bucket.path}`;
      const existing = split.get(key);
      if (existing === undefined) split.set(key, { ...bucket, members: [file] });
      else existing.members.push(file);
    }
    groups = [
      ...groups.filter((g) => g !== largest),
      ...[...split.values()].map(({ path, direct, members }) => ({
        depth: largest.depth + 1,
        path,
        direct,
        files: members,
        settled: direct,
      })),
    ];
  }
  const small = groups.filter((g) => g.files.length < tooSmall);
  if (small.length > 1) {
    groups = groups.filter((g) => g.files.length >= tooSmall);
    groups.push({
      depth: 0,
      path: OTHER_FOLDERS,
      direct: false,
      files: small.flatMap((g) => g.files),
      settled: true,
    });
  }
  return groups.sort(
    (a, b) => byText(a.path, b.path) || (a.direct === b.direct ? 0 : a.direct ? 1 : -1),
  );
}

function groupName(group: Pick<Group, 'path' | 'direct'>): string {
  if (!group.direct) return group.path;
  return group.path === '' ? 'files here' : `${group.path}, top level`;
}

/** Long petals in the middle of a group, short ones at its edges, like a leaf. */
function arrangeGroup(petals: readonly number[], length: (file: number) => number, humps: number) {
  const sorted = [...petals].sort((a, b) => length(b) - length(a) || a - b);
  const rows: number[][] = Array.from({ length: humps }, () => []);
  sorted.forEach((file, index) => {
    const row = rows[index % humps];
    if (Math.floor(index / humps) % 2 === 1) row?.push(file);
    else row?.unshift(file);
  });
  return rows.flat();
}

/** Lays out one flower. The same files and `Graph` always give the same flower. */
export function growFlower(
  source: BloomFiles,
  place: Pick<Place | GardenFlower, 'files' | 'base' | 'species'>,
): Flower {
  const files = place.files.filter((file) => isConnected(source, file));
  const seeds = place.files.filter((file) => !isConnected(source, file));
  const lengths = new Map(files.map((file) => [file, lengthOf(source.files[file]?.lines ?? 0)]));
  if (place.species >= 0 && files.length > 0) {
    // Garden flowers grow to the same size, whatever their longest file is.
    const stretch = Math.max(1, 0.92 / maxNumber(lengths.values()));
    for (const [file, length] of lengths) {
      lengths.set(file, Math.min(1, Math.max(0.26, length * stretch)));
    }
  }
  const lengthFor = (file: number): number => lengths.get(file) ?? 0.2;

  const groups = files.length === 0 ? [] : groupFiles(source, files, place.base);
  const gap = Math.max(groups.length > 1 ? 2.5 : 0.6, files.length * 0.011);
  const step = TAU / Math.max(1, files.length + gap * groups.length);
  const humpSize = groups.length < 4 ? 26 : 400;

  const petals: (Omit<Petal, 'imports' | 'importedBy'> & {
    imports: Petal[];
    importedBy: Petal[];
  })[] = [];
  const petalGroups: PetalGroup[] = [];
  let at = 0;
  groups.forEach((group, groupIndex) => {
    const humps = Math.max(1, Math.round(group.files.length / humpSize));
    arrangeGroup(group.files, lengthFor, humps).forEach((file, offset) => {
      petals.push({
        index: petals.length,
        file,
        group: groupIndex,
        angle: (at + offset + 0.5) * step,
        length: lengthFor(file),
        imports: [],
        importedBy: [],
      });
    });
    petalGroups.push({
      name: groupName(group),
      count: group.files.length,
      middle: (at + group.files.length / 2) * step,
      longest: maxNumber(group.files.map(lengthFor)),
    });
    at += group.files.length + gap;
  });

  const petalOf = new Map(petals.map((petal) => [petal.file, petal]));
  for (const petal of petals) {
    for (const target of source.imports[petal.file] ?? []) {
      const other = petalOf.get(target);
      if (other === undefined) continue;
      petal.imports.push(other);
      other.importedBy.push(petal);
    }
  }
  return {
    petals,
    drawOrder: [...petals].sort((a, b) => b.length - a.length || a.index - b.index),
    seeds,
    seedOf: new Map(seeds.map((file, index) => [file, index])),
    groups: petalGroups,
    petalOf,
    step,
    species: place.species,
  };
}
