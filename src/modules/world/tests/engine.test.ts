import { describe, expect, it } from 'bun:test';
import type { SkyCanvasLike, VisibilityLike } from '@/modules/sky';
import { createWorldEngine, layoutWorld, WORLD_SCENE_SUMMARY } from '@/modules/world';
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
    scene: WORLD_SCENE_SUMMARY,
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
});
