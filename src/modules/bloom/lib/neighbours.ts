import type { Bloom } from './bloom';
import type { GardenFlower, Place } from './places';

/** A flower outside this one that shares imports with it. */
export interface Neighbour {
  /** The garden the flower stands in: this place's own, or one further out. */
  readonly garden: Place;
  readonly flower: GardenFlower;
  /** Imports from that flower into this place, and from this place into it. */
  readonly incoming: number;
  readonly outgoing: number;
}

/**
 * The flowers a place is tied to, strongest first: through one file, or through
 * all of its files. A file is found in the nearest garden both places share.
 */
export function neighboursOf(bloom: Bloom, place: Place, file: number | null): Neighbour[] {
  if (place.parent === null) return [];
  const inside = new Set(place.files);
  const found = new Map<GardenFlower, { garden: Place; incoming: number; outgoing: number }>();
  const see = (other: number, direction: 'incoming' | 'outgoing'): void => {
    if (inside.has(other)) return;
    for (let garden = place.parent; garden !== null; garden = garden.parent) {
      const flower = garden.garden?.flowers[garden.garden.flowerOf[other] ?? -1];
      if (flower === undefined) continue;
      const entry = found.get(flower) ?? { garden, incoming: 0, outgoing: 0 };
      entry[direction] += 1;
      found.set(flower, entry);
      return;
    }
  };
  for (const from of file === null ? place.files : [file]) {
    for (const other of bloom.importedBy[from] ?? []) see(other, 'incoming');
    for (const other of bloom.imports[from] ?? []) see(other, 'outgoing');
  }
  return [...found]
    .map(([flower, entry]) => ({ flower, ...entry }))
    .sort(
      (a, b) =>
        b.incoming + b.outgoing - (a.incoming + a.outgoing) ||
        b.garden.trail.length - a.garden.trail.length ||
        a.flower.index - b.flower.index,
    );
}
