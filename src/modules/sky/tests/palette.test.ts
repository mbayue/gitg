import { describe, expect, it } from 'bun:test';
import {
  createStarField,
  renderSkyFrame,
  SKY_PALETTES,
  type SkyStar,
  type SkyTheme,
  skyBody,
  skyPixelSize,
} from '@/modules/sky';

const SIZE = { width: 48, height: 32 };

function frame(
  theme: SkyTheme,
  time: number,
  lift = 0.55,
  stars: readonly SkyStar[] = [],
): Uint8ClampedArray {
  return renderSkyFrame({ ...SIZE, theme, time, lift, stars });
}

function hexOf(pixels: Uint8ClampedArray, width: number, x: number, y: number): string {
  const offset = (y * width + x) * 4;
  return `#${[0, 1, 2]
    .map((channel) => (pixels[offset + channel] ?? 0).toString(16).padStart(2, '0'))
    .join('')}`;
}

const COLOURS = {
  dark: new Set(SKY_PALETTES.dark),
  light: new Set(SKY_PALETTES.light),
};

describe('sky palette', () => {
  it('is six stops per theme, dark to light', () => {
    expect(SKY_PALETTES.dark).toHaveLength(6);
    expect(SKY_PALETTES.light).toHaveLength(6);
    expect(SKY_PALETTES.dark[0]).toBe('#040d14');
    expect(SKY_PALETTES.light[5]).toBe('#ffe8a8');
  });

  it('uses a coarser grid on phones', () => {
    expect(skyPixelSize(390)).toBeGreaterThan(skyPixelSize(1440));
    expect(skyPixelSize(1440)).toBe(6);
  });
});

describe('sky frame', () => {
  it('is deterministic for a fixed seed, size, time and theme', () => {
    const stars = createStarField(SIZE.width, SIZE.height, 7);
    const first = renderSkyFrame({ ...SIZE, theme: 'dark', time: 2, lift: 0.4, stars });
    const second = renderSkyFrame({ ...SIZE, theme: 'dark', time: 2, lift: 0.4, stars });

    expect(first).toEqual(second);
    expect(createStarField(SIZE.width, SIZE.height, 7)).toEqual(stars);
  });

  it('paints only palette colours, opaque, for both themes', () => {
    for (const theme of ['dark', 'light'] as const) {
      const pixels = frame(theme, 1.5);
      expect(pixels).toHaveLength(SIZE.width * SIZE.height * 4);
      for (let y = 0; y < SIZE.height; y += 1) {
        for (let x = 0; x < SIZE.width; x += 1) {
          expect(pixels[(y * SIZE.width + x) * 4 + 3]).toBe(255);
          expect(COLOURS[theme].has(hexOf(pixels, SIZE.width, x, y))).toBe(true);
        }
      }
    }
  });

  it('dithers: one sky row holds more than one palette stop', () => {
    const pixels = frame('dark', 0);
    const row = new Set<string>();
    for (let x = 0; x < SIZE.width; x += 1) row.add(hexOf(pixels, SIZE.width, x, 4));

    expect(row.size).toBeGreaterThan(1);
  });

  it('is darkest at the top of the night sky and lightest at the body', () => {
    const pixels = frame('dark', 0);
    const top = hexOf(pixels, SIZE.width, 2, 1);
    const body = skyBody({ ...SIZE, lift: 0.55, time: 0 });

    expect(top).toBe(SKY_PALETTES.dark[0] ?? '');
    expect(hexOf(pixels, SIZE.width, Math.round(body.x), Math.round(body.y))).toBe(
      SKY_PALETTES.dark[5] ?? '',
    );
  });

  it('draws stars in dark only, at their twinkled positions', () => {
    const stars = [{ x: 3, y: 2, phase: Math.PI / 2, speed: 0 }];
    const dark = frame('dark', 0, 0.55, stars);
    const light = frame('light', 0, 0.55, stars);

    expect(hexOf(dark, SIZE.width, 3, 2)).toBe('#c8e1e4');
    expect(hexOf(light, SIZE.width, 3, 2)).not.toBe('#c8e1e4');
  });

  it('lifts the sun and the moon as the lift rises', () => {
    const low = skyBody({ ...SIZE, lift: 0, time: 0 });
    const high = skyBody({ ...SIZE, lift: 1, time: 0 });

    expect(high.y).toBeLessThan(low.y);
  });

  it('reuses the provided buffer instead of allocating', () => {
    const buffer = new Uint8ClampedArray(SIZE.width * SIZE.height * 4);
    const pixels = renderSkyFrame(
      { ...SIZE, theme: 'light', time: 1, lift: 0.5, stars: [] },
      buffer,
    );

    expect(pixels).toBe(buffer);
  });
});
