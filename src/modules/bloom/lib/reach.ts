import {
  type BlastRadiusAnalysis,
  buildReverseImportIndex,
  computeBlastRadius,
  type ParsedGraph,
  traceShortestPaths,
} from '@/modules/graph';
import { type Bloom, linkCount } from './bloom';
import type { Neighbour } from './neighbours';
import type { GardenFlower, Place } from './places';

/** The `Blast radius` of a file, folder, package or several files, in Bloom's file ids. */
export interface Reach {
  /** Tells two of them apart: the `Graph` key of what changes, or the ids of several files. */
  readonly origin: string;
  /** The files that change: one, all of a folder or package, or any others together. */
  readonly seeds: readonly number[];
  /** Files one step away, two steps away, and so on, the most connected first. */
  readonly steps: readonly (readonly number[])[];
  /** Files a change can reach, without the ones that change. */
  readonly count: number;
  /** Files that import what changes by its own name; the rest of the first step imports a folder it is in. */
  readonly direct: number;
  /** Steps to each file: 0 for what changes, -1 where a change cannot get. */
  readonly stepOf: Int32Array;
  /** The files one step nearer that a file is reached through. */
  readonly reachedFrom: (file: number) => readonly number[];
}

/** One shortest way for a change to get from one file to another. */
export interface Route {
  /** From the file that changes to the one it reaches; each one imports the one before it. */
  readonly files: readonly number[];
  /**
   * For each file, the folder it imports to get the one before it; `null` where
   * it imports that file itself.
   */
  readonly folders: readonly (string | null)[];
}

/** How much of a `Reach` the picture shows. */
export interface Spread {
  readonly reach: Reach;
  /** Steps the change has taken so far. */
  readonly upTo: number;
  /** Two files and what lies between them, instead of everything in reach. */
  readonly route: {
    readonly files: readonly number[];
    readonly joined: boolean;
    /** A route can start at an imported folder before it reaches a file. */
    readonly folder?: { readonly path: string; readonly anchor: number | undefined };
  } | null;
}

export interface ReachFinder {
  /** `null` when the `Graph` has nothing by this key. */
  readonly reachOf: (key: string) => Reach | null;
  /** What several files reach that change together; each other file counts once. */
  readonly reachOfFiles: (files: readonly number[]) => Reach;
  /** The shortest routes to a file, all equally long; empty when there is none. */
  readonly routesTo: (reach: Reach, file: number) => readonly Route[];
}

/** More routes than this are more than a person compares. */
const MAX_ROUTES = 6;

/**
 * Answers what a change can reach, folder and package imports included. It asks
 * `computeBlastRadius`, as the Summary does; Ask walks the same imports with
 * `blastRadiusHops`, so a change to one must be made to the other.
 */
export function reachFinder(graph: ParsedGraph, bloom: Bloom): ReachFinder {
  const index = buildReverseImportIndex(graph);
  const analyses = new WeakMap<Reach, BlastRadiusAnalysis>();
  const importers = new Map<string, ReadonlySet<string>>();

  const idsOf = (keys: Iterable<string>): number[] =>
    [...keys].flatMap((key) => {
      const file = bloom.fileByKey(key);
      return file === undefined ? [] : [file];
    });

  /** The nearest folder of `target` that `importer` imports, when it does not import the file. */
  const folderBetween = (target: string, importer: string): string | null => {
    let current: string | undefined = target;
    while (current !== undefined) {
      const sources = index.importers.get(current);
      if (sources !== undefined) {
        let members = importers.get(current);
        if (members === undefined) {
          members = new Set(sources);
          importers.set(current, members);
        }
        if (members.has(importer)) {
          return current === target ? null : (index.byKey.get(current)?.attributes.path ?? null);
        }
      }
      current = index.containsParent.get(current);
    }
    return null;
  };

  const reachFrom = (origin: string, keys: readonly string[], direct: number): Reach => {
    const analysis = computeBlastRadius(graph, keys, undefined, index);
    const stepOf = new Int32Array(bloom.files.length).fill(-1);
    const steps: number[][] = Array.from({ length: analysis.maxDepth }, () => []);
    for (const [node, step] of analysis.depths) {
      const file = bloom.fileByKey(node);
      if (file === undefined) continue;
      stepOf[file] = step;
      steps[step - 1]?.push(file);
    }
    for (const files of steps) {
      files.sort((a, b) => linkCount(bloom, b) - linkCount(bloom, a) || a - b);
    }
    const reach: Reach = {
      origin,
      seeds: idsOf(analysis.seedIds),
      steps,
      count: steps.reduce((sum, files) => sum + files.length, 0),
      direct,
      stepOf,
      reachedFrom: (file) => idsOf(analysis.parents.get(bloom.files[file]?.key ?? '') ?? []),
    };
    analyses.set(reach, analysis);
    return reach;
  };

  return {
    reachOf: (key) =>
      index.byKey.has(key) ? reachFrom(key, [key], index.importers.get(key)?.length ?? 0) : null,
    reachOfFiles: (files) => {
      const keys = files.flatMap((file) => bloom.files[file]?.key ?? []);
      const changed = new Set(keys);
      const direct = new Set(keys.flatMap((key) => index.importers.get(key) ?? []));
      return reachFrom(files.join(), keys, [...direct].filter((key) => !changed.has(key)).length);
    },
    routesTo: (reach, file) => {
      const analysis = analyses.get(reach);
      const target = bloom.files[file]?.key;
      if (analysis === undefined || target === undefined) return [];
      return traceShortestPaths(graph, analysis, target, MAX_ROUTES, index.byKey).map((chain) => {
        const files: number[] = [];
        const folders: (string | null)[] = [];
        let before: string | undefined;
        for (const key of chain) {
          const file = bloom.fileByKey(key);
          if (file !== undefined) {
            files.push(file);
            folders.push(
              before === undefined
                ? null
                : bloom.fileByKey(before) === undefined
                  ? (index.byKey.get(before)?.attributes.path ?? null)
                  : folderBetween(before, key),
            );
          }
          before = key;
        }
        return { files, folders };
      });
    },
  };
}

const routeMembers = new WeakMap<readonly number[], ReadonlySet<number>>();

/** How brightly a file shows while a change spreads. */
export function isLit({ reach, upTo, route }: Spread, file: number): boolean {
  if (route !== null) {
    let members = routeMembers.get(route.files);
    if (members === undefined) {
      members = new Set(route.files);
      routeMembers.set(route.files, members);
    }
    return members.has(file);
  }
  const step = reach.stepOf[file] ?? -1;
  return step >= 0 && step <= upTo;
}

export interface FlowerReach {
  /** Files reached after each number of steps, by step; what changes is at 0. */
  readonly atStep: readonly number[];
  /** Latest occupied step and accumulated number of files reached by that step. */
  readonly through: (step: number) => { readonly step: number; readonly count: number } | undefined;
}

export interface ReachTie {
  readonly from: number;
  readonly to: number;
  readonly count: number;
  /** The step in which the change first gets across. */
  readonly step: number;
}

/** A `Reach` seen from a garden: how much of each flower, and how it gets from one to another. */
export interface GardenReach {
  readonly flowers: readonly FlowerReach[];
  /** Widest first. */
  readonly ties: readonly ReachTie[];
}

export function gardenReach(place: Place, reach: Reach): GardenReach {
  const { garden } = place;
  if (garden === null) return { flowers: [], ties: [] };
  const length = reach.steps.length + 1;
  const flowers = garden.flowers.map(() => ({ atStep: new Array<number>(length).fill(0) }));
  const ties = new Map<number, { from: number; to: number; count: number; step: number }>();
  for (const file of place.files) {
    const step = reach.stepOf[file] ?? -1;
    const to = garden.flowerOf[file] ?? -1;
    const flower = flowers[to];
    if (step < 0 || flower === undefined) continue;
    flower.atStep[step] = (flower.atStep[step] ?? 0) + 1;
    const from = garden.flowerOf[reach.reachedFrom(file)[0] ?? -1] ?? -1;
    if (from < 0 || from === to) continue;
    const key = from * garden.flowers.length + to;
    const tie = ties.get(key);
    if (tie === undefined) ties.set(key, { from, to, count: 1, step });
    else {
      tie.count += 1;
      tie.step = Math.min(tie.step, step);
    }
  }
  return {
    flowers: flowers.map(({ atStep }) => {
      const milestones: { step: number; count: number }[] = [];
      let count = 0;
      for (const [step, files] of atStep.entries()) {
        if (files === 0) continue;
        if (step > 0) count += files;
        milestones.push({ step, count });
      }
      return {
        atStep,
        through: (step) => {
          let low = 0;
          let high = milestones.length;
          while (low < high) {
            const middle = (low + high) >>> 1;
            if ((milestones[middle]?.step ?? Infinity) <= step) low = middle + 1;
            else high = middle;
          }
          return milestones[low - 1];
        },
      };
    }),
    ties: [...ties.values()].sort((a, b) => b.count - a.count || a.from - b.from || a.to - b.to),
  };
}

/** The flowers outside a place that hold some of these files, fullest first. */
export function flowersOutside(place: Place, files: readonly number[]): Neighbour[] {
  const inside = new Set(place.files);
  const found = new Map<GardenFlower, { garden: Place; count: number }>();
  for (const file of files) {
    if (inside.has(file)) continue;
    for (let garden = place.parent; garden !== null; garden = garden.parent) {
      const flower = garden.garden?.flowers[garden.garden.flowerOf[file] ?? -1];
      if (flower === undefined) continue;
      const entry = found.get(flower) ?? { garden, count: 0 };
      entry.count += 1;
      found.set(flower, entry);
      break;
    }
  }
  return [...found]
    .map(([flower, { garden, count }]) => ({ flower, garden, incoming: count, outgoing: 0 }))
    .sort((a, b) => b.incoming - a.incoming || a.flower.index - b.flower.index);
}
