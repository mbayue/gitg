import { describe, expect, it } from 'bun:test';
import {
  easeCamera,
  fitCamera,
  layoutWorld,
  projectIsland,
  type WorldCamera,
  worldFreeRect,
} from '@/modules/world';
import { WORLD } from './fixtures';

const VIEWPORT = { width: 1440, height: 900 };

describe('the World camera', () => {
  it('fits every Island into the area free of the header, card and ask bar', () => {
    const items = layoutWorld(WORLD);
    const rect = worldFreeRect(VIEWPORT);
    const camera = fitCamera(items, new Set(), VIEWPORT, rect);

    for (const item of items) {
      const point = projectIsland(item, camera, VIEWPORT);
      expect(point.x - point.r).toBeGreaterThanOrEqual(rect.x - 1);
      expect(point.x + point.r).toBeLessThanOrEqual(rect.x + rect.width + 1);
      expect(point.y - point.r).toBeGreaterThanOrEqual(rect.y - 1);
      expect(point.y + point.r).toBeLessThanOrEqual(rect.y + rect.height + 1);
    }
  });

  it('fits only the focus when one is given, and leaves the rest out', () => {
    const items = layoutWorld(WORLD);
    const rect = worldFreeRect(VIEWPORT);
    const focus = new Set(['package:packages/mini']);
    const camera = fitCamera(items, focus, VIEWPORT, rect);
    const mini = items.find((item) => item.key === 'package:packages/mini');
    if (mini === undefined) throw new Error('missing island');
    const point = projectIsland(mini, camera, VIEWPORT);

    expect(point.x).toBeGreaterThanOrEqual(rect.x);
    expect(point.x).toBeLessThanOrEqual(rect.x + rect.width);
    // The focused island is zoomed in, not merely moved.
    expect(camera.z).toBeGreaterThan(fitCamera(items, new Set(), VIEWPORT, rect).z);
  });

  it('keeps the phone free area above the card sheet and the ask bar', () => {
    const viewport = { width: 390, height: 844 };
    const rect = worldFreeRect(viewport);
    expect(rect.y).toBe(150);
    expect(rect.y + rect.height).toBeLessThan(844 - 0.3 * 844 - 150);
  });

  it('eases toward the target and snaps at k = 1', () => {
    const current: WorldCamera = { x: 0, y: 0, z: 1, ox: 0, oy: 0 };
    const target: WorldCamera = { x: 2, y: 4, z: 2, ox: 10, oy: 20 };

    expect(easeCamera(current, target, 1)).toEqual(target);
    const halfway = easeCamera(current, target, 0.5);
    expect(halfway.x).toBeCloseTo(1, 5);
    expect(halfway.z).toBeCloseTo(1.5, 5);
  });
});
