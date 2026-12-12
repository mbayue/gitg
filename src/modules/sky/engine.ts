import {
  createStarField,
  renderSkyFrame,
  type SkyBody,
  type SkyStar,
  type SkyTheme,
  skyBody,
  skyPixelSize,
} from './palette';

/**
 * The sky's scheduler: it owns the canvas size, the coarse pixel grid, the
 * 20 fps budget, the pause while the tab is hidden and the single still frame
 * under reduced motion. All inputs are injectable so the behaviour is provable
 * without a browser.
 */

export interface SkyImageDataLike {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export interface SkyContextLike {
  createImageData(width: number, height: number): SkyImageDataLike;
  putImageData(image: SkyImageDataLike, x: number, y: number): void;
}

export interface SkyCanvasLike {
  width: number;
  height: number;
  getContext(type: '2d'): SkyContextLike | null;
}

export interface VisibilityLike {
  readonly hidden: boolean;
  subscribe(listener: (hidden: boolean) => void): () => void;
}

export interface SkyEngineOptions {
  readonly canvas: SkyCanvasLike;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly theme: SkyTheme;
  readonly reducedMotion: boolean;
  readonly lift?: number;
  readonly seed?: number;
  readonly schedule?: (callback: (time: number) => void) => number;
  readonly cancel?: (handle: number) => void;
  readonly now?: () => number;
  readonly visibility?: VisibilityLike;
}

export interface SkyEngine {
  start(): void;
  stop(): void;
  setLift(lift: number): void;
  setTheme(theme: SkyTheme): void;
  resize(viewport: { readonly width: number; readonly height: number }): void;
  /** Frames actually painted; a paused or reduced-motion sky stays small. */
  readonly frameCount: number;
  /** Current body position, for the same decoration the frame draws. */
  readonly body: SkyBody;
}

/** 20 frames per second: 50 ms between paints. */
export const SKY_FRAME_INTERVAL_MS = 50;

const DEFAULT_SEED = 20251208;

export function createSkyEngine(options: SkyEngineOptions): SkyEngine {
  const schedule = options.schedule ?? defaultSchedule;
  const cancel = options.cancel ?? defaultCancel;
  const now = options.now ?? (() => performance.now());
  const seed = options.seed ?? DEFAULT_SEED;

  let viewport = options.viewport;
  const visibility = options.visibility ?? documentVisibility();
  let theme = options.theme;
  let lift = clamp01(options.lift ?? 0.55);
  let targetLift = lift;
  let running = false;
  const reducedMotion = options.reducedMotion;
  let frameCount = 0;
  let handle: number | null = null;
  let lastDraw = Number.NEGATIVE_INFINITY;
  let stars: SkyStar[] = [];
  let image: SkyImageDataLike | null = null;
  let context: SkyContextLike | null = null;
  let body: SkyBody = { x: 0, y: 0, radius: 0 };

  const canvas = options.canvas;
  const unsubscribeVisibility = visibility.subscribe((hidden) => {
    if (!running) return;
    if (hidden) {
      cancelPending();
      return;
    }
    if (!reducedMotion && handle === null) handle = schedule(tick);
  });

  function cancelPending(): void {
    if (handle !== null) {
      cancel(handle);
      handle = null;
    }
  }

  function measure(): void {
    const size = skyPixelSize(viewport.width);
    canvas.width = Math.ceil(viewport.width / size);
    canvas.height = Math.ceil(viewport.height / size);
    context = canvas.getContext('2d');
    image = context?.createImageData(canvas.width, canvas.height) ?? null;
    stars = createStarField(canvas.width, canvas.height, seed);
  }

  function draw(timeMs: number): void {
    if (context === null || image === null) return;
    lift += (targetLift - lift) * 0.05;
    const time = timeMs / 1000;
    body = skyBody({ width: canvas.width, height: canvas.height, lift, time });
    renderSkyFrame(
      {
        width: canvas.width,
        height: canvas.height,
        theme,
        time,
        lift,
        stars,
      },
      image.data,
    );
    context.putImageData(image, 0, 0);
    frameCount += 1;
  }

  function tick(time: number): void {
    handle = null;
    if (!running) return;
    if (time - lastDraw >= SKY_FRAME_INTERVAL_MS) {
      lastDraw = time;
      draw(time);
    }
    handle = schedule(tick);
  }

  function start(): void {
    if (running) return;
    running = true;
    measure();
    if (reducedMotion) {
      draw(now());
      return;
    }
    if (visibility.hidden) return;
    handle = schedule(tick);
  }

  function stop(): void {
    running = false;
    cancelPending();
    unsubscribeVisibility();
  }

  function setLift(next: number): void {
    targetLift = clamp01(next);
    // Reduced motion draws no later frames, so jump to the target and repaint now.
    if (running && reducedMotion) {
      lift = targetLift;
      draw(now());
    }
  }

  function setTheme(next: SkyTheme): void {
    theme = next;
    if (running && reducedMotion) draw(now());
  }

  function resize(next: { readonly width: number; readonly height: number }): void {
    viewport = next;
    measure();
    if (running && reducedMotion) draw(now());
  }

  return {
    start,
    stop,
    setLift,
    setTheme,
    resize,
    get frameCount() {
      return frameCount;
    },
    get body() {
      return body;
    },
  };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function defaultSchedule(callback: (time: number) => void): number {
  return globalThis.requestAnimationFrame(callback);
}

function defaultCancel(handle: number): void {
  globalThis.cancelAnimationFrame(handle);
}

/** The document's own visibility, as a subscribable signal. */
export function documentVisibility(): VisibilityLike {
  return {
    get hidden() {
      return globalThis.document?.hidden === true;
    },
    subscribe(listener) {
      const onChange = (): void => listener(globalThis.document?.hidden === true);
      globalThis.document?.addEventListener('visibilitychange', onChange);
      return () => globalThis.document?.removeEventListener('visibilitychange', onChange);
    },
  };
}
