import type {
  SkyCanvasLike,
  SkyContextLike,
  SkyImageDataLike,
  VisibilityLike,
} from '@/modules/sky';
import { documentVisibility, SKY_FRAME_INTERVAL_MS, skyPixelSize } from '@/modules/sky';
import {
  easeCamera,
  fitCamera,
  projectIsland,
  WORLD_CAMERA_GLIDE_MS,
  type WorldCamera,
  type WorldViewport,
  worldBaseScale,
  worldFreeRect,
} from './camera';
import type { WorldLayoutItem } from './layout';
import { renderWorldFrame, type WorldPaintBridge } from './paint';

/**
 * The World's scheduler, built on the sky's own coarse grid and budget: 20 fps,
 * a pause while the tab is hidden, one still frame under reduced motion, and a
 * camera that glides to each answer's focus instead of holding up reading.
 */

export interface WorldBridgeRef {
  readonly from: string;
  readonly to: string;
}

export interface WorldScene {
  /** Islands the answer highlights; empty means "every island". */
  readonly focus: ReadonlySet<string>;
  /** Whether the islands outside the focus should dim. */
  readonly dim: boolean;
  /** Islands holding diagnostics, which get a warm haze. */
  readonly fog: ReadonlySet<string>;
  /** Indices into the World's bridge list that draw in accent. */
  readonly litBridges: ReadonlySet<number>;
}

export const WORLD_SCENE_SUMMARY: WorldScene = {
  focus: new Set(),
  dim: false,
  fog: new Set(),
  litBridges: new Set(),
};

export interface WorldFrameIsland {
  readonly key: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly glow: boolean;
  readonly dim: boolean;
  readonly fog: boolean;
}

export interface WorldFrameInfo {
  readonly islands: readonly WorldFrameIsland[];
  readonly camera: WorldCamera;
}

export interface WorldEngineOptions {
  readonly canvas: SkyCanvasLike;
  readonly viewport: WorldViewport;
  readonly theme: 'light' | 'dark';
  readonly reducedMotion: boolean;
  readonly layout: readonly WorldLayoutItem[];
  readonly bridges: readonly WorldBridgeRef[];
  readonly scene: WorldScene;
  readonly schedule?: (callback: (time: number) => void) => number;
  readonly cancel?: (handle: number) => void;
  readonly now?: () => number;
  readonly visibility?: VisibilityLike;
  readonly onFrame?: (frame: WorldFrameInfo) => void;
}

export interface WorldEngine {
  start(): void;
  stop(): void;
  setLayout(layout: readonly WorldLayoutItem[], bridges: readonly WorldBridgeRef[]): void;
  setScene(scene: WorldScene): void;
  setTheme(theme: 'light' | 'dark'): void;
  resize(viewport: WorldViewport): void;
  /** Frames actually painted; a paused or reduced-motion world stays small. */
  readonly frameCount: number;
  readonly camera: WorldCamera;
}

interface PositionedIsland {
  readonly item: WorldLayoutItem;
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** One camera move: from where it is to the fit of the new focus, eased out. */
interface WorldGlide {
  readonly from: WorldCamera;
  readonly to: WorldCamera;
  /** Timestamp shared with the scheduler's frame times. */
  readonly start: number;
}

export function createWorldEngine(options: WorldEngineOptions): WorldEngine {
  const schedule = options.schedule ?? ((callback) => globalThis.requestAnimationFrame(callback));
  const cancel = options.cancel ?? ((handle) => globalThis.cancelAnimationFrame(handle));
  const now = options.now ?? (() => performance.now());
  const visibility = options.visibility ?? documentVisibility();
  const reducedMotion = options.reducedMotion;

  let viewport = options.viewport;
  let theme = options.theme;
  let layout = options.layout;
  let bridges = options.bridges;
  let scene = options.scene;
  let pixel = skyPixelSize(viewport.width);
  let running = false;
  let frameCount = 0;
  let handle: number | null = null;
  let lastDraw = Number.NEGATIVE_INFINITY;
  let image: SkyImageDataLike | null = null;
  let context: SkyContextLike | null = null;

  let target: WorldCamera = fitCamera(layout, scene.focus, viewport, worldFreeRect(viewport));
  let camera: WorldCamera = reducedMotion ? target : { ...target, z: target.z * 0.6 };
  let glide: WorldGlide | null = null;
  let lastTime: number | null = null;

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
    pixel = skyPixelSize(viewport.width);
    const canvas = options.canvas;
    canvas.width = Math.ceil(viewport.width / pixel);
    canvas.height = Math.ceil(viewport.height / pixel);
    context = canvas.getContext('2d');
    image = context?.createImageData(canvas.width, canvas.height) ?? null;
  }

  function positionIslands(): PositionedIsland[] {
    const base = worldBaseScale(viewport);
    return layout.map((item) => {
      const point = projectIsland(item, camera, viewport, base);
      return { item, x: point.x, y: point.y, r: point.r };
    });
  }

  /**
   * An Island is framed when its whole coast and shallow ring sit inside the
   * area the camera must leave free. Anything outside it is either off-screen
   * or under the answer card, the history strip or the ask bar, so it is not
   * painted and gets no label: every Island on screen is clear of the card.
   */
  function framedIslands(positioned: readonly PositionedIsland[]): PositionedIsland[] {
    const rect = worldFreeRect(viewport);
    const epsilon = 1;
    return positioned.filter((entry) => {
      const reach = entry.r * 1.5;
      return (
        entry.x - reach >= rect.x - epsilon &&
        entry.x + reach <= rect.x + rect.width + epsilon &&
        entry.y - reach >= rect.y - epsilon &&
        entry.y + reach <= rect.y + rect.height + epsilon
      );
    });
  }

  function bridgeGeometries(positioned: readonly PositionedIsland[]): WorldPaintBridge[] {
    const byKey = new Map(positioned.map((entry) => [entry.item.key, entry]));
    const geometries: WorldPaintBridge[] = [];
    bridges.forEach((bridge, index) => {
      const from = byKey.get(bridge.from);
      const to = byKey.get(bridge.to);
      if (from === undefined || to === undefined) return;
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      geometries.push({
        ax: (from.x + Math.cos(angle) * from.r * 1.05) / pixel,
        ay: (from.y + Math.sin(angle) * from.r * 1.05) / pixel,
        bx: (to.x - Math.cos(angle) * to.r * 1.15) / pixel,
        by: (to.y - Math.sin(angle) * to.r * 1.15) / pixel,
        lit: scene.litBridges.has(index),
      });
    });
    return geometries;
  }

  function islandState(key: string): { glow: boolean; dim: boolean; fog: boolean } {
    const focused = scene.focus.size === 0 || scene.focus.has(key);
    return {
      glow: focused,
      dim: scene.dim && scene.focus.size > 0 && !scene.focus.has(key),
      fog: scene.fog.has(key),
    };
  }

  function draw(timeMs: number): void {
    if (context === null || image === null) return;
    const framed = framedIslands(positionIslands());
    renderWorldFrame(
      {
        width: image.width,
        height: image.height,
        theme,
        time: timeMs / 1000,
        reducedMotion,
        islands: framed.map((entry) => ({
          key: entry.item.key,
          x: entry.x / pixel,
          y: entry.y / pixel,
          r: Math.max(1, entry.r / pixel),
          seed: entry.item.seed,
          ...islandState(entry.item.key),
        })),
        bridges: bridgeGeometries(framed),
        dimUnlitBridges: scene.dim,
      },
      image.data,
    );
    context.putImageData(image, 0, 0);
    frameCount += 1;
    options.onFrame?.({
      islands: framed.map((entry) => ({
        key: entry.item.key,
        label: entry.item.label,
        x: entry.x,
        y: entry.y,
        r: entry.r,
        ...islandState(entry.item.key),
      })),
      camera,
    });
  }

  function tick(time: number): void {
    handle = null;
    if (!running) return;
    advanceCamera(time);
    lastTime = time;
    if (time - lastDraw >= SKY_FRAME_INTERVAL_MS) {
      lastDraw = time;
      draw(time);
    }
    handle = schedule(tick);
  }

  /** Eases out to the target and lands exactly on it at the glide duration. */
  function advanceCamera(time: number): void {
    if (glide === null) return;
    const progress = Math.min(1, Math.max(0, (time - glide.start) / WORLD_CAMERA_GLIDE_MS));
    const eased = 1 - (1 - progress) ** 3;
    camera = progress >= 1 ? glide.to : easeCamera(glide.from, glide.to, eased);
    if (progress >= 1) glide = null;
  }

  function planGlide(): void {
    glide = { from: camera, to: target, start: lastTime ?? now() };
  }

  function start(): void {
    if (running) return;
    running = true;
    measure();
    target = fitCamera(layout, scene.focus, viewport, worldFreeRect(viewport));
    if (reducedMotion) {
      camera = target;
      glide = null;
      draw(now());
      return;
    }
    planGlide();
    if (visibility.hidden) return;
    handle = schedule(tick);
  }

  function stop(): void {
    running = false;
    cancelPending();
    unsubscribeVisibility();
  }

  function refocus(): void {
    target = fitCamera(layout, scene.focus, viewport, worldFreeRect(viewport));
    if (reducedMotion) {
      camera = target;
      glide = null;
      if (running) draw(now());
      return;
    }
    planGlide();
  }

  function setLayout(
    next: readonly WorldLayoutItem[],
    nextBridges: readonly WorldBridgeRef[],
  ): void {
    layout = next;
    bridges = nextBridges;
    refocus();
  }

  function setScene(next: WorldScene): void {
    scene = next;
    refocus();
  }

  function setTheme(next: 'light' | 'dark'): void {
    theme = next;
    if (running && reducedMotion) draw(now());
  }

  function resize(next: WorldViewport): void {
    viewport = next;
    measure();
    refocus();
    if (running && reducedMotion) draw(now());
  }

  return {
    start,
    stop,
    setLayout,
    setScene,
    setTheme,
    resize,
    get frameCount() {
      return frameCount;
    },
    get camera() {
      return camera;
    },
  };
}
