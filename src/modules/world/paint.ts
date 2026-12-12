import { SKY_PALETTES, type SkyTheme } from '@/modules/sky';

/**
 * The Sea chart, as pure pixels. It shares the sky's palette, coarse grid and
 * Bayer dither, so the World looks native to gitg; nothing here touches the DOM
 * and no image is ever loaded.
 */

export type Rgb = readonly [number, number, number];

export interface WorldPalette {
  /** Sea colours, darkest to lightest: the sky's own six stops. */
  readonly sea: readonly Rgb[];
  /** Land colours, deepest to sand. */
  readonly land: readonly Rgb[];
  readonly accent: Rgb;
  readonly warn: Rgb;
  readonly line: Rgb;
}

/** Only reachable if a palette were empty, which the sky's own stops never are. */
const EMPTY_COLOUR: Rgb = [0, 0, 0];

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;

const LAND_HEX: Record<SkyTheme, readonly string[]> = {
  dark: ['#06120f', '#12291f', '#21452f', '#3f6b45', '#8ea56f', '#dccf98'],
  light: ['#2a4f36', '#3f7046', '#679657', '#a8be72', '#e3d79e', '#fff3cf'],
};

const ACCENT_HEX: Record<SkyTheme, string> = { dark: '#2dd4bf', light: '#0f766e' };
const WARN_HEX: Record<SkyTheme, string> = { dark: '#f2c15c', light: '#a86a00' };
const LINE_HEX: Record<SkyTheme, string> = { dark: '#5f8f94', light: '#2b6a86' };

function rgb(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

export function worldPalette(theme: SkyTheme): WorldPalette {
  return {
    sea: SKY_PALETTES[theme].map(rgb),
    land: LAND_HEX[theme].map(rgb),
    accent: rgb(ACCENT_HEX[theme]),
    warn: rgb(WARN_HEX[theme]),
    line: rgb(LINE_HEX[theme]),
  };
}

export interface WorldPaintIsland {
  readonly key: string;
  /** Centre in coarse pixels. */
  readonly x: number;
  readonly y: number;
  /** Coast radius in coarse pixels. */
  readonly r: number;
  readonly seed: readonly [number, number, number];
  readonly glow: boolean;
  readonly dim: boolean;
  readonly fog: boolean;
}

export interface WorldPaintBridge {
  /** Bridge endpoints in coarse pixels, already clipped to the coasts. */
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly lit: boolean;
}

export interface WorldFrameInput {
  readonly width: number;
  readonly height: number;
  readonly theme: SkyTheme;
  /** Seconds since the scene started; a still frame passes `0`. */
  readonly time: number;
  readonly reducedMotion: boolean;
  readonly islands: readonly WorldPaintIsland[];
  readonly bridges: readonly WorldPaintBridge[];
  /** Draw the Bridges that are not lit at all (the default draws them dimmed). */
  readonly dimUnlitBridges?: boolean;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function pick(palette: readonly Rgb[], value: number, x: number, y: number): Rgb {
  const last = palette.length - 1;
  const scaled = clamp01(value) * last;
  const low = Math.floor(scaled);
  const threshold = ((BAYER[(y & 3) * 4 + (x & 3)] ?? 0) + 0.5) / 16;
  const colour = palette[scaled - low > threshold ? Math.min(low + 1, last) : low];
  return colour ?? EMPTY_COLOUR;
}

function bayer(x: number, y: number): number {
  return ((BAYER[(y & 3) * 4 + (x & 3)] ?? 0) + 0.5) / 16;
}

function put(
  buffer: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  colour: Rgb,
): void {
  const px = x | 0;
  const py = y | 0;
  if (px < 0 || py < 0 || px >= width || py >= height) return;
  const offset = (py * width + px) * 4;
  buffer[offset] = colour[0];
  buffer[offset + 1] = colour[1];
  buffer[offset + 2] = colour[2];
  buffer[offset + 3] = 255;
}

function blend(
  buffer: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  colour: Rgb,
  alpha: number,
): void {
  if (alpha < bayer(x, y)) return;
  put(buffer, width, height, x, y, colour);
}

/** A dotted sea lane; `offset` animates the dots toward the island depended on. */
function dotted(
  buffer: Uint8ClampedArray,
  width: number,
  height: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  colour: Rgb,
  offset: number,
): void {
  const length = Math.hypot(bx - ax, by - ay);
  if (length < 1) return;
  for (let step = 0; step <= length; step += 1) {
    if ((Math.floor(step + offset) & 3) >= 2) continue;
    put(
      buffer,
      width,
      height,
      ax + ((bx - ax) * step) / length,
      ay + ((by - ay) * step) / length,
      colour,
    );
  }
}

/** The irregular coastline: three harmonics seeded by the island key. */
function coast(seed: readonly [number, number, number], angle: number): number {
  return (
    1 +
    0.16 * Math.sin(3 * angle + seed[0]) +
    0.09 * Math.sin(5 * angle + seed[1]) +
    0.05 * Math.sin(9 * angle + seed[2])
  );
}

/**
 * Renders one frame of RGBA pixels into `target` (reused across frames) and
 * returns it. The buffer must hold `width * height * 4` bytes.
 */
export function renderWorldFrame(
  input: WorldFrameInput,
  target?: Uint8ClampedArray,
): Uint8ClampedArray {
  const { width, height } = input;
  const pixels = target ?? new Uint8ClampedArray(width * height * 4);
  const palette = worldPalette(input.theme);
  const time = input.reducedMotion ? 0 : input.time;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let value =
        0.16 +
        0.05 * Math.sin(x * 0.23 + time * 0.9 + Math.sin(y * 0.31) * 2) +
        0.03 * Math.sin(y * 0.5 - time * 0.7);
      // A slow chart grid, drawn from the world's own drift.
      const gx = (((x + time * 1.5) % 12) + 12) % 12;
      const gy = (((y + time * 0.9) % 12) + 12) % 12;
      if (gx < 1 || gy < 1) value += input.theme === 'dark' ? 0.12 : 0.05;
      put(pixels, width, height, x, y, pick(palette.sea, value, x, y));
    }
  }

  for (const bridge of input.bridges) {
    if (!bridge.lit && input.dimUnlitBridges === true) continue;
    dotted(
      pixels,
      width,
      height,
      bridge.ax,
      bridge.ay,
      bridge.bx,
      bridge.by,
      bridge.lit ? palette.accent : palette.line,
      bridge.lit && !input.reducedMotion ? -time * 10 : 0,
    );
  }

  for (const island of input.islands) {
    const reach = Math.floor(island.r * 1.45);
    const minX = Math.floor(island.x - reach);
    const maxX = Math.ceil(island.x + reach);
    const minY = Math.floor(island.y - reach);
    const maxY = Math.ceil(island.y + reach);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const dx = x - island.x;
        const dy = y - island.y;
        const q = Math.hypot(dx, dy) / (island.r * coast(island.seed, Math.atan2(dy, dx) * 2));
        if (q < 1) {
          let value =
            q > 0.8
              ? 0.93
              : 0.28 +
                (1 - q) * 0.55 +
                0.06 * Math.sin(x * 0.9 + island.seed[0]) * Math.sin(y * 0.8 + island.seed[1]);
          if (island.dim) value *= 0.5;
          put(pixels, width, height, x, y, pick(palette.land, value, x, y));
          if (island.fog) {
            blend(
              pixels,
              width,
              height,
              x,
              y,
              palette.warn,
              0.35 + 0.3 * Math.sin(x * 0.6 + time * 1.4) * Math.sin(y * 0.7 - time),
            );
          }
        } else if (q < 1.32) {
          if (island.glow && q > 1.1 && q < 1.24) {
            blend(pixels, width, height, x, y, palette.accent, 0.95);
          } else if (!island.dim) {
            put(pixels, width, height, x, y, pick(palette.sea, 0.36 - (q - 1) * 0.5, x, y));
          }
        }
      }
    }
  }

  return pixels;
}
