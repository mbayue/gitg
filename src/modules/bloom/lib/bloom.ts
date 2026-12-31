import type { ParsedGraph } from '@/modules/graph';
import {
  type BloomFile,
  type BloomFiles,
  type FolderSummary,
  isConnected,
  readFiles,
} from './files';
import { type Flower, growFlower } from './flower';
import {
  canPlant,
  type GardenFlower,
  insideFlower,
  type Place,
  type Planting,
  wholeRepository,
} from './places';

/**
 * A `Repository` grown from its stored `Graph`: every place a person can open,
 * and where each file is. Places and flowers are grown when first asked for and
 * then kept, so moving around never lays the same flower out twice.
 */
export interface Bloom {
  readonly files: readonly BloomFile[];
  readonly folders: readonly FolderSummary[];
  /** File ids each file imports, and the ones that import it. */
  readonly imports: readonly (readonly number[])[];
  readonly importedBy: readonly (readonly number[])[];
  readonly planting: Planting;
  /** The ways this `Repository` can be planted, with more than one flower each but the first. */
  readonly plantings: readonly Planting[];
  readonly root: Place;
  readonly fileByKey: (key: string) => number | undefined;
  /** Goes inside one flower of a garden. */
  readonly inside: (garden: Place, flower: GardenFlower) => Place;
  /** The flower itself: of a place that is one flower, or of a flower in a garden. */
  readonly flower: (place: Place | GardenFlower) => Flower;
  /** Follows a trail from the root as far as it exists. */
  readonly follow: (trail: readonly number[]) => Place;
  /** The one flower a file is a petal or a seed of. */
  readonly placeOfFile: (file: number) => Place;
  /** The deepest place that still holds all of these files. */
  readonly placeOfFiles: (files: readonly number[]) => Place;
  /** The deepest place that still holds everything in a folder; the root for an unknown one. */
  readonly placeOfFolder: (path: string) => Place;
}

const PLANTINGS: readonly Planting[] = ['folder', 'package', 'community'];

/** A planting that the `Repository` has no use for grows by folder instead. */
export function growBloom(graph: ParsedGraph, name: string, wanted: Planting = 'folder'): Bloom {
  const source: BloomFiles = readFiles(graph);
  const plantings = PLANTINGS.filter((choice) => canPlant(source, choice));
  const planting = plantings.includes(wanted) ? wanted : 'folder';
  const root = wholeRepository(source, name, planting);
  const places = new Map<GardenFlower, Place>();
  const flowers = new Map<Place | GardenFlower, Flower>();

  const inside = (garden: Place, flower: GardenFlower): Place => {
    const known = places.get(flower);
    if (known !== undefined) return known;
    const place = insideFlower(source, garden, flower);
    places.set(flower, place);
    return place;
  };

  /** Goes down while one flower holds every one of these files. */
  const placeOfAll = (files: readonly number[]): Place => {
    let place = root;
    while (place.garden !== null) {
      const { flowerOf, flowers: choices } = place.garden;
      const index = flowerOf[files[0] ?? -1] ?? -1;
      const flower = choices[index];
      if (flower === undefined || files.some((file) => flowerOf[file] !== index)) break;
      place = inside(place, flower);
    }
    return place;
  };

  return {
    files: source.files,
    folders: source.folders,
    imports: source.imports,
    importedBy: source.importedBy,
    planting,
    plantings,
    root,
    fileByKey: (key) => source.byKey.get(key),
    inside,
    flower: (place) => {
      const known = flowers.get(place);
      if (known !== undefined) return known;
      const flower = growFlower(source, place);
      flowers.set(place, flower);
      return flower;
    },
    follow: (trail) => {
      let place = root;
      for (const index of trail) {
        const flower = place.garden?.flowers[index];
        if (flower === undefined) break;
        place = inside(place, flower);
      }
      return place;
    },
    placeOfFile: (file) => placeOfAll([file]),
    placeOfFiles: placeOfAll,
    placeOfFolder: (path) => {
      const normalized = path.replace(/\/+$/, '');
      if (normalized === '') return root;
      const prefix = `${normalized}/`;
      const files: number[] = [];
      for (let index = 0; index < source.files.length; index += 1) {
        if (source.files[index]?.path.startsWith(prefix)) files.push(index);
      }
      return files.length === 0 ? root : placeOfAll(files);
    },
  };
}

export interface FileLinks {
  readonly imports: readonly number[];
  readonly importedBy: readonly number[];
}

/** Imports in and out of a file, the most connected first. */
export function linksOf(bloom: Bloom, file: number): FileLinks {
  const byLinks = (a: number, b: number): number =>
    linkCount(bloom, b) - linkCount(bloom, a) || a - b;
  return {
    imports: [...(bloom.imports[file] ?? [])].sort(byLinks),
    importedBy: [...(bloom.importedBy[file] ?? [])].sort(byLinks),
  };
}

export const linkCount = (bloom: Bloom, file: number): number =>
  (bloom.imports[file]?.length ?? 0) + (bloom.importedBy[file]?.length ?? 0);

export const isPetal = (bloom: Bloom, file: number): boolean => isConnected(bloom, file);
