/**
 * The ordered-dither sky, as pure math. Nothing here touches the DOM: the
 * engine (`engine.ts`) owns scheduling, and this file owns colour and pixels.
 *
 * The palette, the 4x4 Bayer matrix, the horizon, the cloud bands and the water
 * shimmer follow the committed M5 design reference; the frame is drawn at a
 * coarse pixel size and expanded by the browser's `image-rendering: pixelated`.
 */

export type SkyTheme = 'light' | 'dark';

/** Coarse pixel size in CSS pixels. Phones get a coarser grid, so fewer pixels. */
export function skyPixelSize(viewportWidth: number): number {
  return viewportWidth < 640 ? 8 : 6;
}

/** The six-stop palette for a theme, darkest to lightest. */
export const SKY_PALETTES: Record<SkyTheme, readonly string[]> = {
  dark: ['#040d14', '#07202c', '#0d3a48', '#17606b', '#3f9a9a', '#d8ece6'],
  light: ['#2f86b8', '#5aa9d2', '#8fc9e0', '#bfe2e6', '#e0f1ec', '#ffe8a8'],
};

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;

const RGB: Record<SkyTheme, ReadonlyArray<readonly [number, number, number]>> = {
  dark: SKY_PALETTES.dark.map((hex) => [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]),
  light: SKY_PALETTES.light.map((hex) => [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]),
};

/** One star, in coarse-pixel coordinates, with its own twinkle. */
export interface SkyStar {
  readonly x: number;
  readonly y: number;
  readonly phase: number;
  readonly speed: number;
}

/** Deterministic 32-bit PRNG: the same seed always yields the same star field. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stars only live in the upper part of the night sky, as in the reference. */
export function createStarField(width: number, height: number, seed: number): SkyStar[] {
  const random = mulberry32(seed);
  const horizon = height * 0.88;
  const count = Math.round((width * height) / 1100);
  const stars: SkyStar[] = [];
  for (let index = 0; index < count; index += 1) {
    stars.push({
      x: Math.floor(random() * width),
      y: Math.floor(random() * horizon * 0.6),
      phase: random() * 6.28,
      speed: 0.6 + random() * 1.6,
    });
  }
  return stars;
}

/** Where the sun (light) or moon (dark) sits, in coarse-pixel coordinates. */
export interface SkyBody {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

/**
 * The body's height follows the lift: `0` near the horizon, `1` high in the
 * sky. Analysis progress nudges the lift; decoration only, never a progress
 * indicator.
 */
export function skyBody(input: {
  readonly width: number;
  readonly height: number;
  readonly lift: number;
  readonly time: number;
}): SkyBody {
  const horizon = input.height * 0.88;
  const shortest = Math.min(input.width, input.height);
  return {
    x: input.width * 0.85,
    y: horizon - shortest * (0.06 + clamp01(input.lift) * 0.22) - Math.sin(input.time * 0.35) * 1.6,
    radius: Math.max(5, shortest * 0.05),
  };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export interface SkyFrameInput {
  readonly width: number;
  readonly height: number;
  readonly theme: SkyTheme;
  /** Seconds since the scene started. */
  readonly time: number;
  readonly lift: number;
  readonly stars: readonly SkyStar[];
}

/**
 * Renders one frame of RGBA pixels. Pass `target` to reuse a buffer across
 * frames; it is returned and must be at least `width * height * 4` bytes.
 */
export function renderSkyFrame(
  input: SkyFrameInput,
  target?: Uint8ClampedArray,
): Uint8ClampedArray {
  const { width, height } = input;
  const pixels = target ?? new Uint8ClampedArray(width * height * 4);
  const palette = RGB[input.theme];
  const last = palette.length - 1;
  const horizon = height * 0.88;
  const body = skyBody(input);
  const glow = 0.2 + Math.sin(input.time * 0.5) * 0.04;
  const time = input.time;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let value: number;
      if (y < horizon) {
        const distance = Math.hypot(x - body.x, y - body.y);
        const band = 1 - Math.abs(y / horizon - 0.55) * 1.6 > 0 ? 1 : 0;
        const cloud =
          Math.max(
            0,
            Math.sin((x + time * 2.2) * 0.09 + Math.sin(y * 0.21) * 1.5) *
              Math.sin((x + time * 1.3) * 0.031 - y * 0.13),
          ) *
          0.16 *
          band;
        value = (y / horizon) * 0.78 + Math.max(0, 1 - distance / (body.radius * 3)) * glow + cloud;
        if (distance < body.radius) value = 1;
      } else {
        const depth = (y - horizon) / (height - horizon);
        const shimmer = Math.sin(y * 1.7 + x * 0.05 - time * 2.4) > -0.2 ? 1 : 0.3;
        value =
          0.12 +
          depth * 0.1 +
          Math.max(
            0,
            1 -
              Math.abs(x - body.x + Math.sin(y * 0.9 + time * 1.3) * 1.2) /
                (body.radius * (1.2 + depth * 2)),
          ) *
            (0.5 - depth * 0.35) *
            shimmer;
      }

      const scaled = clamp01(value) * last;
      const low = Math.floor(scaled);
      const threshold = ((BAYER[(y % 4) * 4 + (x % 4)] ?? 0) + 0.5) / 16;
      const index = scaled - low > threshold ? Math.min(low + 1, last) : low;
      const colour = palette[index] ?? palette[0];
      if (colour === undefined) continue;
      const offset = (y * width + x) * 4;
      pixels[offset] = colour[0];
      pixels[offset + 1] = colour[1];
      pixels[offset + 2] = colour[2];
      pixels[offset + 3] = 255;
    }
  }

  if (input.theme === 'dark') {
    const [red, green, blue] = STAR_COLOUR;
    for (const star of input.stars) {
      const alpha = 0.5 + 0.5 * Math.sin(time * star.speed + star.phase);
      if (alpha < 0.55) continue;
      const offset = (star.y * width + star.x) * 4;
      pixels[offset] = red;
      pixels[offset + 1] = green;
      pixels[offset + 2] = blue;
      pixels[offset + 3] = 255;
    }
  }

  return pixels;
}

const STAR_COLOUR = [200, 225, 228] as const;
