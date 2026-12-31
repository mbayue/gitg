import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { useThemeStore } from '@/modules/theme';
import { arrangeGarden } from './lib/arrange';
import type { Bloom } from './lib/bloom';
import {
  type BloomTheme,
  drawImports,
  drawPetals,
  drawSeeds,
  type FlowerView,
  petalFills,
} from './lib/draw';
import type { GardenFlower, Place } from './lib/places';
import { pictureTurn } from './lib/stage';
import { readTheme } from './lib/theme';

/** Sharp on every screen, and drawn only once. */
const RATIO = 2;

function drawPortrait(
  ctx: CanvasRenderingContext2D,
  bloom: Bloom,
  size: number,
  theme: BloomTheme,
): void {
  const fills = petalFills(ctx, theme.dark);
  ctx.setTransform(RATIO, 0, 0, RATIO, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const draw = (what: Place | GardenFlower, spot: Pick<FlowerView, 'x' | 'y' | 'radius'>): void => {
    const flower = bloom.flower(what);
    const view: FlowerView = {
      ...spot,
      turn: pictureTurn(what),
      lens: 0,
      lensAngle: 0,
      openness: () => 1,
      alpha: () => 1,
    };
    if (spot.radius > 20) drawImports(ctx, flower, view, theme, null, 0.42);
    drawSeeds(ctx, flower, view, theme, null, 1);
    drawPetals(ctx, flower, view, fills, null, RATIO);
  };
  const { root } = bloom;
  if (root.garden === null) {
    draw(root, { x: size / 2, y: size / 2, radius: size / 2 - 1 });
    return;
  }
  const spots = arrangeGarden(root.garden, { x: 0, y: 0, width: size, height: size }, 0);
  root.garden.flowers.forEach((flower, index) => {
    const spot = spots[index];
    if (spot !== undefined) draw(flower, spot);
  });
}

/** A small still picture of a whole `Repository`. The words beside it say what it is. */
export function FlowerPortrait({
  bloom,
  size,
}: {
  readonly bloom: Bloom;
  readonly size: number;
}): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d') ?? null;
    if (canvas === null || ctx === null) return;
    drawPortrait(ctx, bloom, size, readTheme(canvas, theme === 'dark'));
  }, [bloom, size, theme]);
  return (
    <span aria-hidden="true">
      <canvas
        ref={canvasRef}
        width={size * RATIO}
        height={size * RATIO}
        style={{ width: size, height: size }}
      />
    </span>
  );
}
