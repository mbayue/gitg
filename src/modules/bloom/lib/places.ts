import { type BloomFiles, type Folder, isConnected } from './files';

/** A place with more connected files than this opens as a garden instead of one flower. */
export const MAX_PETALS = 420;

/** Flowers a garden aims for before the smallest folders share one. */
const MAX_FLOWERS = 19;
/** Files each flower gets when one flat folder is split in alphabetical order. */
const PETALS_PER_RANGE = 170;
/** Files without imports count for this much of a petal when folders are weighed. */
const SEED_WEIGHT = 0.12;

/** One flower of a garden, seen from outside. */
export interface GardenFlower {
  readonly index: number;
  /** Short name for labels. */
  readonly name: string;
  /** Full name: the folder path, or what the flower gathers. */
  readonly title: string;
  readonly base: string;
  /** The one folder this flower stands for; absent when it gathers several or a part. */
  readonly folder: Folder | null;
  readonly files: readonly number[];
  readonly petals: number;
  /** Picks the flower's shape and colours. */
  readonly species: number;
}

/** Imports between two flowers of a garden, in both directions together. */
export interface Tie {
  readonly from: number;
  readonly to: number;
  readonly count: number;
}

export interface Garden {
  readonly flowers: readonly GardenFlower[];
  /** The flower that holds a file, by file id; -1 when the file is outside this garden. */
  readonly flowerOf: Int16Array;
  /** Strongest first. */
  readonly ties: readonly Tie[];
}

/** Somewhere a person can be: inside one flower, or in a garden of them. */
export interface Place {
  /** The flower chosen in each garden on the way here. Empty for the whole `Repository`. */
  readonly trail: readonly number[];
  readonly parent: Place | null;
  readonly name: string;
  readonly title: string;
  readonly base: string;
  readonly folder: Folder | null;
  readonly files: readonly number[];
  readonly petals: number;
  /** -1 for the whole `Repository`. */
  readonly species: number;
  /** `null` when the place is one flower. */
  readonly garden: Garden | null;
}

interface Part {
  readonly title: string;
  readonly base: string;
  readonly folder: Folder | null;
  readonly files: readonly number[];
  readonly named: 'path' | 'words';
}

/** A folder, or the files directly in a folder whose subfolders became flowers of their own. */
interface Piece {
  readonly folder: Folder;
  readonly own: boolean;
  readonly size: number;
}

export const countPetals = (source: BloomFiles, files: readonly number[]): number =>
  files.reduce((sum, file) => sum + (isConnected(source, file) ? 1 : 0), 0);

const filesOf = (piece: Piece): readonly number[] =>
  piece.own ? piece.folder.own : piece.folder.all;

function piecesOf(source: BloomFiles, folder: Folder): Piece[] {
  const weigh = (petals: number, files: number): number => petals + files * SEED_WEIGHT;
  const whole = (item: Folder): Piece => ({
    folder: item,
    own: false,
    size: weigh(item.petals, item.all.length),
  });
  const total = weigh(folder.petals, folder.all.length);
  let pieces: Piece[] = [whole(folder)];
  // Keep opening the largest folder until the garden has enough flowers.
  for (let turn = 0; turn < 90; turn += 1) {
    const [largest] = pieces
      .filter(
        (piece) =>
          !piece.own &&
          piece.folder.folders.length > 0 &&
          (piece.folder === folder ||
            (piece.size > total * 0.075 && piece.folder.petals > 60) ||
            (piece.folder.folders.length === 1 && piece.folder.own.length === 0)),
      )
      .sort((a, b) => b.size - a.size);
    if (largest === undefined) break;
    const enough = pieces.filter((piece) => piece.size > total * 0.01).length >= MAX_FLOWERS - 2;
    if (enough && largest.folder.petals < MAX_PETALS) break;
    const { own, folders } = largest.folder;
    pieces = [
      ...pieces.filter((piece) => piece !== largest),
      ...folders.map(whole),
      ...(own.length > 0
        ? [{ folder: largest.folder, own: true, size: weigh(countPetals(source, own), own.length) }]
        : []),
    ];
  }
  return pieces.sort((a, b) => b.size - a.size);
}

function partsByFolder(source: BloomFiles, folder: Folder): Part[] {
  const pieces = piecesOf(source, folder);
  const total = pieces.reduce((sum, piece) => sum + piece.size, 0);
  const kept = pieces.filter((piece, index) => index < MAX_FLOWERS && piece.size > total * 0.0085);
  let rest = pieces.filter((piece) => !kept.includes(piece));
  const parts: Part[] = kept.map((piece) => ({
    title: piece.folder.path || 'top files',
    base: piece.folder.path,
    folder: piece.own ? null : piece.folder,
    files: filesOf(piece),
    named: 'path',
  }));

  // Small folders grow with their neighbours: one flower for each parent they share.
  const depth = folder.path === '' ? 0 : folder.path.split('/').length;
  const prefix = folder.path === '' ? '' : `${folder.path}/`;
  const kin = new Map<string, Piece[]>();
  for (const piece of rest) {
    const segment = piece.folder.path.split('/')[depth] ?? '';
    kin.set(segment, [...(kin.get(segment) ?? []), piece]);
  }
  for (const [segment, members] of kin) {
    if (segment === '' || members.length < 3) continue;
    if (members.reduce((sum, piece) => sum + piece.size, 0) <= total * 0.012) continue;
    parts.push({
      title: `${prefix}${segment}, the rest`,
      base: prefix + segment,
      folder: null,
      files: members.flatMap(filesOf),
      named: 'words',
    });
    rest = rest.filter((piece) => !members.includes(piece));
  }
  if (rest.length > 0) {
    parts.push({
      title:
        rest.length === 1 ? rest[0]?.folder.path || 'top files' : `${rest.length} small folders`,
      base: rest.length === 1 ? (rest[0]?.folder.path ?? folder.path) : folder.path,
      folder: null,
      files: rest.flatMap(filesOf),
      named: rest.length === 1 ? 'path' : 'words',
    });
  }
  return parts;
}

/** Too many files for one flower and no folders to go by: beds in alphabetical order. */
function partsByName(source: BloomFiles, files: readonly number[], base: string): Part[] {
  const prefix = base === '' ? '' : `${base}/`;
  const inner = (file: number): string => {
    const path = source.files[file]?.path ?? '';
    return path.startsWith(prefix) ? path.slice(prefix.length) : path;
  };
  const tag = (file: number | undefined): string => {
    if (file === undefined) return '';
    const first = inner(file).split('/')[0] ?? '';
    const stem = first.replace(/(?!^)\..*$/, '');
    return stem.slice(0, 12).replace(/[-_.]+$/, '') || first;
  };
  const sorted = [...files].sort((a, b) => (inner(a) < inner(b) ? -1 : 1));
  const beds = Math.ceil(countPetals(source, files) / PETALS_PER_RANGE);
  const perBed = countPetals(source, files) / beds;
  const ranges: number[][] = [[]];
  let petals = 0;
  for (const file of sorted) {
    if (petals >= perBed && ranges.length < beds) {
      ranges.push([]);
      petals = 0;
    }
    ranges.at(-1)?.push(file);
    petals += isConnected(source, file) ? 1 : 0;
  }
  const used = new Map<string, number>();
  return ranges.map((range) => {
    const first = tag(range[0]);
    const last = tag(range.at(-1));
    const name = first === last ? first : `${first} to ${last}`;
    const seen = (used.get(name) ?? 0) + 1;
    used.set(name, seen);
    return {
      title: seen === 1 ? name : `${name}, part ${seen}`,
      base,
      folder: null,
      files: range,
      named: 'words',
    };
  });
}

const COMMON_ROOTS = new Set(['packages', 'src', 'apps', 'crates', 'libs']);

function shortName(part: Part): string {
  const segments = part.title.split('/');
  if (part.named === 'words' || segments.length < 2) return part.title;
  if (segments.length === 2 && COMMON_ROOTS.has(segments[0] ?? '')) return segments[1] ?? '';
  return segments.slice(-2).join('/');
}

function tiesOf(source: BloomFiles, files: readonly number[], flowerOf: Int16Array): Tie[] {
  const counts = new Map<number, number>();
  for (const file of files) {
    const here = flowerOf[file] ?? -1;
    for (const target of source.imports[file] ?? []) {
      const there = flowerOf[target] ?? -1;
      if (there < 0 || there === here) continue;
      const key = Math.min(here, there) * 1000 + Math.max(here, there);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([key, count]) => ({ from: Math.floor(key / 1000), to: key % 1000, count }))
    .sort((a, b) => b.count - a.count || a.from - b.from || a.to - b.to);
}

function growGarden(source: BloomFiles, place: Omit<Place, 'garden'>): Garden | null {
  if (place.petals <= MAX_PETALS) return null;
  let parts =
    place.folder !== null && place.folder.folders.length > 0
      ? partsByFolder(source, place.folder)
      : [];
  // One flower would only lead to the same files again.
  if (parts.length < 2) parts = partsByName(source, place.files, place.base);
  const flowerOf = new Int16Array(source.files.length).fill(-1);
  const flowers = parts.map((part, index): GardenFlower => {
    for (const file of part.files) flowerOf[file] = index;
    return {
      index,
      name: shortName(part),
      title: part.title,
      base: part.base,
      folder: part.folder,
      files: part.files,
      petals: countPetals(source, part.files),
      species: Math.max(0, place.species) + index,
    };
  });
  return { flowers, flowerOf, ties: tiesOf(source, place.files, flowerOf) };
}

export function wholeRepository(source: BloomFiles, name: string): Place {
  const place = {
    trail: [],
    parent: null,
    name,
    title: name,
    base: '',
    folder: source.top,
    files: source.top.all,
    petals: source.top.petals,
    species: -1,
  };
  return { ...place, garden: growGarden(source, place) };
}

export function insideFlower(source: BloomFiles, parent: Place, flower: GardenFlower): Place {
  const place = {
    trail: [...parent.trail, flower.index],
    parent,
    name: flower.name,
    title: flower.title,
    base: flower.base,
    folder: flower.folder,
    files: flower.files,
    petals: flower.petals,
    species: flower.species,
  };
  return { ...place, garden: growGarden(source, place) };
}
