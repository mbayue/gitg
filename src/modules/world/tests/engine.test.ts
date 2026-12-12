import { describe, expect, it } from 'bun:test';
import type { SkyCanvasLike, VisibilityLike } from '@/modules/sky';
import {
  cameraSettled,
  createWorldEngine,
  fitCamera,
  layoutWorld,
  WORLD_SCENE_SUMMARY,
  worldFreeRect,
} from '@/modules/world';
import { WORLD } from './fixtures';

function fakeCanvas(): SkyCanvasLike {
  return {
    width: 0,
    height: 0,
    getContext: () => ({
      createImageData: (width, height) => ({
        data: new Uint8ClampedArray(width * height * 4),
        width,
        height,
      }),
      putImageData: () => undefined,
    }),
  };
}

function fakeVisibility(hidden = false): VisibilityLike & { set(hidden: boolean): void } {
  let isHidden = hidden;
  const listeners = new Set<(hidden: boolean) => void>();
  return {
    get hidden() {
      return isHidden;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      isHidden = next;
      for (const listener of listeners) listener(next);
    },
  };
}

/** A scheduler whose pending frames can be inspected, run and cancelled. */
function scheduler() {
  let nextId = 1;
  const pending = new Map<number, (time: number) => void>();
  return {
    get size() {
      return pending.size;
    },
    schedule(callback: (time: number) => void): number {
      const id = nextId;
      nextId += 1;
      pending.set(id, callback);
      return id;
    },
    cancel(id: number): void {
      pending.delete(id);
    },
    run(time: number): void {
      const entry = pending.entries().next();
      if (entry.done === true) throw new Error('no frame scheduled');
      pending.delete(entry.value[0]);
      entry.value[1](time);
    },
  };
}

function engineWith(options: {
  readonly reducedMotion?: boolean;
  readonly visibility?: VisibilityLike;
  readonly viewport?: { width: number; height: number };
  readonly scene?: Parameters<typeof createWorldEngine>[0]['scene'];
  readonly onFrame?: Parameters<typeof createWorldEngine>[0]['onFrame'];
}) {
  const frames = scheduler();
  const engine = createWorldEngine({
    canvas: fakeCanvas(),
    viewport: options.viewport ?? { width: 800, height: 600 },
    theme: 'dark',
    reducedMotion: options.reducedMotion ?? false,
    layout: layoutWorld(WORLD),
    bridges: WORLD.bridges,
    scene: options.scene ?? WORLD_SCENE_SUMMARY,
    schedule: frames.schedule,
    cancel: frames.cancel,
    now: () => 0,
    visibility: options.visibility ?? fakeVisibility(),
    ...(options.onFrame !== undefined ? { onFrame: options.onFrame } : {}),
  });
  return { engine, frames };
}

describe('the World engine', () => {
  it('paints at the 20 fps budget', () => {
    const { engine, frames } = engineWith({});
    engine.start();
    frames.run(0);
    frames.run(25);
    frames.run(50);
    expect(engine.frameCount).toBe(2);
    engine.stop();
  });

  it('pauses while the tab is hidden and resumes when it returns', () => {
    const visibility = fakeVisibility();
    const { engine, frames } = engineWith({ visibility });
    engine.start();
    frames.run(0);
    expect(engine.frameCount).toBe(1);

    visibility.set(true);
    expect(frames.size).toBe(0);
    visibility.set(false);
    expect(frames.size).toBe(1);
    frames.run(50);
    expect(engine.frameCount).toBe(2);
    engine.stop();
    expect(frames.size).toBe(0);
  });

  it('draws one still frame under reduced motion', () => {
    const { engine, frames } = engineWith({ reducedMotion: true });
    engine.start();
    expect(engine.frameCount).toBe(1);
    expect(frames.size).toBe(0);
    engine.stop();
  });

  it('starts hidden, drawing nothing until the tab becomes visible', () => {
    const visibility = fakeVisibility(true);
    const { engine, frames } = engineWith({ visibility });
    engine.start();
    expect(engine.frameCount).toBe(0);
    expect(frames.size).toBe(0);

    visibility.set(false);
    frames.run(0);
    expect(engine.frameCount).toBe(1);
    engine.stop();
  });

  it('snaps a stage change under reduced motion with one still frame', () => {
    const focus = new Set([WORLD.islands[0]?.key ?? '']);
    const scene = { focus, dim: true, fog: new Set<string>(), litBridges: new Set<number>() };
    const { engine, frames } = engineWith({ reducedMotion: true });
    const target = fitCamera(
      layoutWorld(WORLD),
      focus,
      { width: 800, height: 600 },
      worldFreeRect({ width: 800, height: 600 }),
    );

    engine.start();
    const before = engine.frameCount;
    engine.setScene(scene);

    expect(frames.size).toBe(0);
    expect(engine.frameCount).toBe(before + 1);
    expect(cameraSettled(engine.camera, target)).toBe(true);
    engine.stop();
  });

  it('glides the camera to a new focus in under 700 ms, ease-out', () => {
    const viewport = { width: 800, height: 600 };
    const focus = new Set([WORLD.islands[0]?.key ?? '']);
    const { engine, frames } = engineWith({
      scene: { focus, dim: true, fog: new Set(), litBridges: new Set() },
    });
    const target = fitCamera(layoutWorld(WORLD), focus, viewport, worldFreeRect(viewport));

    engine.start();
    const start = engine.camera;
    frames.run(0);
    frames.run(325);
    const half = engine.camera;
    frames.run(650);

    expect(cameraSettled(engine.camera, target)).toBe(true);
    expect(engine.camera.z).toBe(target.z);
    // Ease-out: the first half of the glide covers more than the second.
    expect(Math.abs(half.z - start.z)).toBeGreaterThan(Math.abs(target.z - half.z));
    engine.stop();
  });

  it('reports label positions in CSS pixels for the HTML buttons', () => {
    const positions: Array<{ key: string; x: number }> = [];
    const { engine, frames } = engineWith({
      onFrame: (frame) => {
        for (const island of frame.islands) positions.push({ key: island.key, x: island.x });
      },
    });

    engine.start();
    for (let index = 0; index < 20; index += 1) frames.run(index * 50);
    engine.stop();

    const last = positions.slice(-WORLD.islands.length);
    expect(last).toHaveLength(WORLD.islands.length);
    for (const island of last) {
      expect(island.x).toBeGreaterThan(0);
      expect(island.x).toBeLessThan(800);
    }
  });

  it('frames only the focused Island when the rest fall outside the card-free area', () => {
    const focus = new Set([WORLD.islands[0]?.key ?? '']);
    const frames = new Map<string, number>();
    const { engine, frames: scheduler } = engineWith({
      scene: { focus, dim: true, fog: new Set(), litBridges: new Set() },
      onFrame: (frame) => {
        for (const island of frame.islands)
          frames.set(island.key, (frames.get(island.key) ?? 0) + 1);
      },
    });

    engine.start();
    for (let index = 0; index < 20; index += 1) scheduler.run(index * 50);
    engine.stop();

    // The camera zoomed onto the focused Island; the other one is under the
    // card/outside the free area, so it is neither painted nor given a label.
    expect([...frames.keys()]).toEqual([WORLD.islands[0]?.key ?? '']);
  });
});
