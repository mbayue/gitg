/**
 * Public entry point of Bloom: a `Repository` as a flower, a file as a petal
 * (Spec #87, ADR 0013). Everything here is pure and runs without a browser.
 *
 * Two sibling entry points keep the bundles apart: `setting.ts` is all that
 * today's site loads, and `bloom-canvas.tsx` draws.
 */
export { type Area, arrangeGarden, type Spot } from './lib/arrange';
export {
  type Bloom,
  type FileLinks,
  growBloom,
  isPetal,
  linkCount,
  linksOf,
} from './lib/bloom';
export type { BloomFile } from './lib/files';
export { type FoundFiles, findFiles, isQuery } from './lib/find';
export type { Flower, Petal, PetalGroup } from './lib/flower';
export { type Neighbour, neighboursOf } from './lib/neighbours';
export {
  type Coloring,
  type Dye,
  type LegendEntry,
  type Paint,
  paintOf,
  typeName,
} from './lib/paint';
export {
  type Garden,
  type GardenFlower,
  MAX_PETALS,
  type Place,
  type Planting,
  type Tie,
} from './lib/places';
export {
  flowersOutside,
  type GardenReach,
  gardenReach,
  isLit,
  type Reach,
  type ReachFinder,
  type Route,
  reachFinder,
  type Spread,
} from './lib/reach';
