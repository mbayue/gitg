import type { Flower, Petal } from './flower';

/**
 * Petal colours, base to tip. They stay the same by day and by night; everything
 * around the petals comes from the `--bloom-*` tokens in `styles/tokens.css`.
 */
export const PETAL_COLORS = [
  ['#c4103f', '#ff5a7d'],
  ['#f07a00', '#ffc23d'],
  ['#6a1fb8', '#b98bff'],
  ['#e8380d', '#ff8a4f'],
  ['#a10f6d', '#f25fc0'],
  ['#e39a00', '#ffe07a'],
  ['#2446c8', '#7fb2ff'],
  ['#8c0f2a', '#e8404f'],
  ['#d9489b', '#ffb3dc'],
  ['#4a148c', '#8d5bea'],
  ['#b5480a', '#ffae5c'],
  ['#123a9e', '#4f8df5'],
] as const;

/** In a garden every flower is a species: a small harmony of petal colours. */
const SPECIES = [
  [0, 3, 7],
  [5, 1, 10],
  [2, 9, 4],
  [6, 11, 2],
  [4, 8, 0],
  [3, 1, 5],
  [8, 4, 0],
  [9, 6, 11],
] as const;

const ROOT_PALETTE_SIZE = 9;

/** Which of `PETAL_COLORS` a group of petals wears. */
export function colorIndex(species: number, group: number): number {
  // A whole repository in one flower cycles across ROOT_PALETTE_SIZE colours, one per folder.
  if (species < 0) return group % ROOT_PALETTE_SIZE;
  const harmony = SPECIES[species % SPECIES.length];
  return harmony?.[group % harmony.length] ?? 0;
}

const swatch = (index: number, dark: boolean): string =>
  (PETAL_COLORS[index] ?? PETAL_COLORS[0])[dark ? 1 : 0];

/** The colour that stands for one flower in lists. */
export const flowerColor = (species: number, dark: boolean): string =>
  swatch(colorIndex(Math.max(0, species), 0), dark);

/** The colour that stands for one petal in lists. */
export const petalColor = (flower: Flower, petal: Petal, dark: boolean): string =>
  swatch(colorIndex(flower.species, petal.group), dark);
