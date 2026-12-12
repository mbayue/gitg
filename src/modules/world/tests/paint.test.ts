import { describe, expect, it } from 'bun:test';
import { SKY_PALETTES } from '@/modules/sky';
import { renderWorldFrame, type WorldFrameInput, worldPalette } from '@/modules/world';

function frame(overrides: Partial<WorldFrameInput> = {}): WorldFrameInput {
  return {
    width: 120,
    height: 80,
    theme: 'dark',
    time: 1.5,
    reducedMotion: false,
    islands: [
      {
        key: 'a',
        x: 40,
        y: 40,
        r: 14,
        seed: [1, 2, 3],
        glow: true,
        dim: false,
        fog: false,
      },
      {
        key: 'b',
        x: 85,
        y: 35,
        r: 9,
        seed: [4, 5, 6],
        glow: false,
        dim: true,
        fog: true,
      },
    ],
    bridges: [{ ax: 54, ay: 40, bx: 76, by: 35, lit: true }],
    ...overrides,
  };
}

describe('the Sea chart painter', () => {
  it('uses the sky palette for the sea in both themes', () => {
    for (const theme of ['dark', 'light'] as const) {
      const palette = worldPalette(theme);
      expect(palette.sea).toHaveLength(SKY_PALETTES[theme].length);
      palette.sea.forEach((colour, index) => {
        const hex = SKY_PALETTES[theme][index] ?? '';
        expect(colour).toEqual([
          Number.parseInt(hex.slice(1, 3), 16),
          Number.parseInt(hex.slice(3, 5), 16),
          Number.parseInt(hex.slice(5, 7), 16),
        ]);
      });
    }
  });

  it('paints every pixel opaque, and only from its palette', () => {
    const buffer = renderWorldFrame(frame());
    const palette = worldPalette('dark');
    const allowed = new Set(
      [...palette.sea, ...palette.land, palette.accent, palette.warn, palette.line].map((colour) =>
        colour.join(','),
      ),
    );

    for (let offset = 0; offset < buffer.length; offset += 4) {
      expect(buffer[offset + 3]).toBe(255);
      const colour = `${buffer[offset]},${buffer[offset + 1]},${buffer[offset + 2]}`;
      expect(allowed.has(colour)).toBe(true);
    }
  });

  it('is deterministic for one frame and changes with the scene', () => {
    const first = renderWorldFrame(frame());
    const second = renderWorldFrame(frame());
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);

    const haze = renderWorldFrame(
      frame({
        islands: frame().islands.map((island) => ({ ...island, fog: true })),
      }),
    );
    expect(Buffer.from(first).equals(Buffer.from(haze))).toBe(false);
  });

  it('draws a still frame under reduced motion regardless of the clock', () => {
    const moving = renderWorldFrame(frame({ time: 4 }));
    const still = renderWorldFrame(frame({ time: 4, reducedMotion: true }));
    const later = renderWorldFrame(frame({ time: 40, reducedMotion: true }));
    expect(Buffer.from(still).equals(Buffer.from(later))).toBe(true);
    expect(Buffer.from(moving).equals(Buffer.from(still))).toBe(false);
  });

  it('reuses the target buffer instead of allocating per frame', () => {
    const target = new Uint8ClampedArray(120 * 80 * 4);
    expect(renderWorldFrame(frame(), target)).toBe(target);
  });
});
