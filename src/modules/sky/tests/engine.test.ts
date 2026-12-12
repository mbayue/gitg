import { describe, expect, it } from 'bun:test';
import {
  createSkyEngine,
  SKY_FRAME_INTERVAL_MS,
  type SkyCanvasLike,
  type SkyEngine,
  type VisibilityLike,
} from '@/modules/sky';

/**
 * The engine is driven by injected scheduling and visibility signals, so every
 * behaviour below is observable without a browser or a real animation frame.
 */

interface Harness {
  readonly canvas: SkyCanvasLike;
  readonly paints: number[];
  readonly scheduler: { pending: Array<(time: number) => void> };
  readonly visibility: VisibilityLike & { setHidden(hidden: boolean): void };
  /** Runs every queued frame callback at the given timestamp. */
  advance(time: number): void;
  readonly painted: () => number;
}

function harness(options: { reducedMotion?: boolean; hidden?: boolean } = {}): Harness {
  const paints: number[] = [];
  const pending: Array<(time: number) => void> = [];
  let hidden = options.hidden ?? false;
  const listeners = new Set<(hidden: boolean) => void>();

  const canvas: SkyCanvasLike = {
    width: 0,
    height: 0,
    getContext: () => ({
      createImageData: (width, height) => ({
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
      }),
      putImageData: (data) => {
        paints.push(data.width);
      },
    }),
  };

  const visibility: Harness['visibility'] = {
    get hidden() {
      return hidden;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setHidden: (next) => {
      hidden = next;
      for (const listener of listeners) listener(next);
    },
  };

  return {
    canvas,
    paints,
    scheduler: { pending },
    visibility,
    advance: (time) => {
      const callbacks = pending.splice(0);
      for (const callback of callbacks) callback(time);
    },
    painted: () => paints.length,
  };
}

function engineFor(box: Harness, options: { reducedMotion?: boolean } = {}): SkyEngine {
  return createSkyEngine({
    canvas: box.canvas,
    viewport: { width: 720, height: 480 },
    theme: 'dark',
    reducedMotion: options.reducedMotion ?? false,
    visibility: box.visibility,
    schedule: (callback) => {
      box.scheduler.pending.push(callback);
      return 1;
    },
    cancel: () => {
      box.scheduler.pending.length = 0;
    },
    now: () => 0,
  });
}

describe('sky engine', () => {
  it('sizes the canvas from the coarse pixel grid', () => {
    const box = harness();
    engineFor(box).start();

    expect(box.canvas.width).toBe(120);
    expect(box.canvas.height).toBe(80);
  });

  it('draws at most one frame per 50 ms', () => {
    const box = harness();
    engineFor(box).start();

    box.advance(0);
    expect(box.painted()).toBe(1);

    box.advance(SKY_FRAME_INTERVAL_MS / 2);
    expect(box.painted()).toBe(1);

    box.advance(SKY_FRAME_INTERVAL_MS);
    expect(box.painted()).toBe(2);
  });

  it('draws exactly one still frame under reduced motion', () => {
    const box = harness();
    engineFor(box, { reducedMotion: true }).start();

    expect(box.painted()).toBe(1);
    expect(box.scheduler.pending).toHaveLength(0);

    box.advance(1000);
    expect(box.painted()).toBe(1);
  });

  it('repaints the still frame when the theme or lift changes under reduced motion', () => {
    const box = harness();
    const engine = engineFor(box, { reducedMotion: true });
    engine.start();
    expect(box.painted()).toBe(1);

    engine.setTheme('light');
    expect(box.painted()).toBe(2);

    engine.setLift(0.9);
    expect(box.painted()).toBe(3);
  });

  it('pauses while the tab is hidden and resumes on return', () => {
    const box = harness();
    engineFor(box).start();

    box.advance(0);
    expect(box.painted()).toBe(1);

    box.visibility.setHidden(true);
    expect(box.scheduler.pending).toHaveLength(0);
    box.advance(SKY_FRAME_INTERVAL_MS * 4);
    expect(box.painted()).toBe(1);

    box.visibility.setHidden(false);
    expect(box.scheduler.pending).toHaveLength(1);
    box.advance(SKY_FRAME_INTERVAL_MS * 5);
    expect(box.painted()).toBe(2);
  });

  it('does not start the loop while the tab starts hidden', () => {
    const box = harness({ hidden: true });
    engineFor(box).start();

    expect(box.painted()).toBe(0);
    expect(box.scheduler.pending).toHaveLength(0);

    box.visibility.setHidden(false);
    box.advance(0);
    expect(box.painted()).toBe(1);
  });

  it('stops scheduling after stop()', () => {
    const box = harness();
    const engine = engineFor(box);
    engine.start();
    engine.stop();

    expect(box.scheduler.pending).toHaveLength(0);
    box.advance(0);
    expect(box.painted()).toBe(0);
  });

  it('raises the sun or moon as the lift rises', () => {
    const box = harness();
    const engine = engineFor(box);
    engine.start();
    box.advance(0);
    const low = engine.body.y;

    engine.setLift(1);
    for (let time = SKY_FRAME_INTERVAL_MS; time < 4000; time += SKY_FRAME_INTERVAL_MS) {
      box.advance(time);
    }
    expect(engine.body.y).toBeLessThan(low);
  });
});
