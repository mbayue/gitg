import type { Garden } from './places';

export interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Spot {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

const GOLDEN_ANGLE = 2.39996;
const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/** Sizes tried, each a little smaller, until the flowers fit without touching. */
const MAX_ROUNDS = 24;
const MAX_NUDGES = 420;

/**
 * Stands the flowers of a garden in an area: bigger flowers for more files, no
 * overlap, and `labelHeight` free below each one for its name. Pure, so the
 * same garden in the same area always stands the same way.
 */
export function arrangeGarden(garden: Garden, area: Area, labelHeight: number): readonly Spot[] {
  const { flowers } = garden;
  const weights = flowers.map((f) => (f.petals + f.files.length * 0.25 + 6) ** 0.36);
  const covered = weights.reduce((sum, weight) => sum + Math.PI * weight * weight, 0);
  let scale = Math.sqrt((area.width * area.height * 0.66) / covered);
  for (let round = 1; ; round += 1, scale *= 0.94) {
    const { spots, overlap } = nudge(weights, scale, area, labelHeight);
    if (overlap < 1 || round === MAX_ROUNDS) return spots;
  }
}

function nudge(
  weights: readonly number[],
  scale: number,
  area: Area,
  labelHeight: number,
): { spots: readonly Spot[]; overlap: number } {
  const count = weights.length;
  const largest = Math.min(area.width, area.height) * 0.3;
  const spots = weights.map((weight, index) => {
    const angle = index * GOLDEN_ANGLE + 0.6;
    const distance = Math.sqrt((index + 0.3) / count);
    return {
      x: area.x + area.width * (0.5 + 0.44 * distance * Math.cos(angle)),
      y: area.y + area.height * (0.5 + 0.42 * distance * Math.sin(angle)),
      radius: Math.min(weight * scale, largest),
    };
  });
  let overlap = 0;
  for (let turn = 0; turn < MAX_NUDGES; turn += 1) {
    overlap = 0;
    spots.forEach((a, index) => {
      for (const b of spots.slice(index + 1)) {
        const dx = b.x - a.x || 0.1;
        const dy = b.y - a.y || 0.1;
        const distance = Math.hypot(dx, dy);
        const room = labelHeight * (Math.abs(dy) / distance);
        const missing = a.radius + b.radius + 3 + room - distance;
        if (missing <= 0) continue;
        overlap = Math.max(overlap, missing);
        const push = (missing / distance) * 0.7;
        const share = b.radius / (a.radius + b.radius);
        a.x -= dx * push * share;
        a.y -= dy * push * share;
        b.x += dx * push * (1 - share);
        b.y += dy * push * (1 - share);
      }
    });
    for (const spot of spots) {
      spot.x = clamp(spot.x, area.x + spot.radius, area.x + area.width - spot.radius);
      spot.y = clamp(
        spot.y,
        area.y + spot.radius,
        area.y + area.height - spot.radius - labelHeight,
      );
    }
    if (overlap < 1) break;
  }
  return { spots, overlap };
}
