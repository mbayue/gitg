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

/** From simple to complex, base to tip. They stand on different paper by day and by night. */
const HEAT_COLORS = {
  light: [
    ['#efcf85', '#fff3cf'],
    ['#f0a72c', '#ffd163'],
    ['#e2571a', '#ff8d4a'],
    ['#ad0f3a', '#e5365f'],
    ['#3f0726', '#7d1a4c'],
  ],
  dark: [
    ['#24594a', '#3a7a64'],
    ['#6d7f2e', '#a7b548'],
    ['#d08a1c', '#ffc23d'],
    ['#ec5a33', '#ff9468'],
    ['#ffb9cd', '#fff0f4'],
  ],
} as const;

/** The complexity, out of 100, where each of `HEAT_COLORS` begins. */
export const HEAT_STEPS = [0, 3, 7, 16, 35] as const;

/** How many commits changed a file, where each of `HEAT_COLORS` begins. */
export const COMMIT_STEPS = [0, 1, 3, 6, 12] as const;

/** A file the `Analysis` did not measure. */
const UNKNOWN = { light: ['#b98aa0', '#d9b3c4'], dark: ['#4d6b60', '#6f8f83'] } as const;

/** Source files have the yellow that documents would have, so these stand apart. */
const DOCUMENT = ['#0b7a75', '#5fd6c9'] as const;

/** Where the colours for complexity start in `petalColors`. */
export const FIRST_HEAT = PETAL_COLORS.length;
export const UNKNOWN_COLOR = FIRST_HEAT + HEAT_STEPS.length;
export const DOCUMENT_COLOR = UNKNOWN_COLOR + 1;

/** Every colour a petal can have, base to tip. */
export const petalColors = (dark: boolean): readonly (readonly [string, string])[] => {
  const theme = dark ? 'dark' : 'light';
  return [...PETAL_COLORS, ...HEAT_COLORS[theme], UNKNOWN[theme], DOCUMENT];
};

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

const COLORS = { light: petalColors(false), dark: petalColors(true) };

/** One colour that stands for a petal in lists, lines and seeds. */
export function swatch(index: number, dark: boolean): string {
  const [base, tip] = COLORS[dark ? 'dark' : 'light'][index] ?? PETAL_COLORS[0];
  // Simple files are nearly as light as the paper by day, so there the base is used.
  return dark ? tip : base;
}
