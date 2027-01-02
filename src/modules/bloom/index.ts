/**
 * Public entry point of Bloom: a `Repository` as a flower, a file as a petal
 * (Spec #87, ADR 0013). Everything here is pure and runs without a browser.
 *
 * Sibling entry points keep the bundles apart: `bloom-canvas.tsx` and
 * `flower-portrait.tsx` draw, and `examples.ts` has the gardens of the home page.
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
  type ChangedPetals,
  type Coloring,
  type CommitCounts,
  type Dye,
  type FileType,
  filesOfTypes,
  type LegendEntry,
  type Paint,
  type PetalChange,
  type PetalMark,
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
export { growPlainFlower } from './lib/plain';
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
export { type Box, endOfPath, isCrossed } from './lib/room';
