import type { WorldLayoutItem } from './layout';

/**
 * The World camera: no free pan or zoom. It fits the focused Islands into the
 * screen area left free by the header, the answer card and the ask bar, and it
 * glides there when an answer directs it.
 */

export interface WorldRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** `z` is a multiplier on the base scale; `ox`/`oy` shift the fitted centre. */
export interface WorldCamera {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly ox: number;
  readonly oy: number;
}

export interface WorldViewport {
  readonly width: number;
  readonly height: number;
}

export interface WorldProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

export const WORLD_MIN_ZOOM = 0.2;
export const WORLD_MAX_ZOOM = 2.6;
/** Fraction of the shorter viewport side the layout spans before zoom. */
export const WORLD_BASE_SCALE = 0.42;
/**
 * A stage direction moves the camera for this long, ease-out. Short enough that
 * the card is read at once; long enough to read as a glide, not a jump.
 */
export const WORLD_CAMERA_GLIDE_MS = 650;

export function worldBaseScale(viewport: WorldViewport): number {
  return Math.min(viewport.width, viewport.height) * WORLD_BASE_SCALE;
}

/**
 * The area the camera must leave free: below the header, left of the answer
 * card on desktop, above the card sheet and the ask bar on a phone.
 */
export function worldFreeRect(viewport: WorldViewport): WorldRect {
  if (viewport.width < 640) {
    const bottom = viewport.height * 0.3 + 160;
    return {
      x: 12,
      y: 150,
      width: Math.max(1, viewport.width - 24),
      height: Math.max(1, viewport.height - 150 - bottom),
    };
  }
  return {
    x: 24,
    y: 120,
    width: Math.max(1, viewport.width - 24 - 390),
    height: Math.max(1, viewport.height - 120 - 200),
  };
}

/**
 * Fits the focus Islands into `rect`. The bounding box includes the coast and
 * a little room for the label above it.
 */
export function fitCamera(
  items: readonly WorldLayoutItem[],
  focus: ReadonlySet<string>,
  viewport: WorldViewport,
  rect: WorldRect = worldFreeRect(viewport),
): WorldCamera {
  const focused = items.filter((item) => focus.size === 0 || focus.has(item.key));
  if (focused.length === 0) {
    return {
      x: 0,
      y: 0,
      z: 1,
      ox: rect.x + rect.width / 2 - viewport.width / 2,
      oy: rect.y + rect.height / 2 - viewport.height / 2,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const item of focused) {
    minX = Math.min(minX, item.x - item.r * 1.5);
    maxX = Math.max(maxX, item.x + item.r * 1.5);
    minY = Math.min(minY, item.y - item.r * 1.5 - 0.12);
    maxY = Math.max(maxY, item.y + item.r * 1.5);
  }

  const base = worldBaseScale(viewport);
  const width = Math.max(0.001, maxX - minX);
  const height = Math.max(0.001, maxY - minY);
  const z = clamp(
    Math.min(rect.width / (width * base), rect.height / (height * base)),
    WORLD_MIN_ZOOM,
    WORLD_MAX_ZOOM,
  );

  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z,
    ox: rect.x + rect.width / 2 - viewport.width / 2,
    oy: rect.y + rect.height / 2 - viewport.height / 2,
  };
}

/** One Island's centre and coast radius in CSS pixels. */
export function projectIsland(
  item: WorldLayoutItem,
  camera: WorldCamera,
  viewport: WorldViewport,
  base: number = worldBaseScale(viewport),
): WorldProjectedPoint {
  return {
    x: viewport.width / 2 + (item.x - camera.x) * base * camera.z + camera.ox,
    y: viewport.height / 2 + (item.y - camera.y) * base * camera.z + camera.oy,
    r: Math.max(3, item.r * base * camera.z),
  };
}

/** Eases the camera toward its target; `1` snaps (reduced motion). */
export function easeCamera(current: WorldCamera, target: WorldCamera, k: number): WorldCamera {
  const mix = clamp(k, 0, 1);
  return {
    x: current.x + (target.x - current.x) * mix,
    y: current.y + (target.y - current.y) * mix,
    z: current.z + (target.z - current.z) * mix,
    ox: current.ox + (target.ox - current.ox) * mix,
    oy: current.oy + (target.oy - current.oy) * mix,
  };
}

export function cameraSettled(current: WorldCamera, target: WorldCamera): boolean {
  return (
    Math.abs(current.x - target.x) +
      Math.abs(current.y - target.y) +
      Math.abs(current.z - target.z) +
      Math.abs(current.ox - target.ox) / 40 +
      Math.abs(current.oy - target.oy) / 40 <
    0.001
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
