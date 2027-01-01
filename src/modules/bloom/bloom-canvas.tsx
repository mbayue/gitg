import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { useThemeStore } from '@/modules/theme';
import type { Bloom } from './lib/bloom';
import type { Dye } from './lib/paint';
import type { GardenFlower, Place } from './lib/places';
import type { Spread } from './lib/reach';
import { type Mood, type Point, Stage } from './lib/stage';
import { readTheme } from './lib/theme';

export type { Mood };

/** Sharper than this costs time and cannot be seen. */
const MAX_RATIO = 2;
const NONE: readonly never[] = [];
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/**
 * The drawing. It fills its container; the flowers keep to the part given by
 * the `areaClassName` element, so the page's CSS alone decides where they go.
 *
 * The picture is one image to assistive technology. The page around it must
 * offer everything that a click on it does.
 */
export function BloomCanvas({
  bloom,
  place,
  file,
  found,
  picked,
  fallen = NONE,
  spread,
  dye,
  mood = null,
  label,
  compact,
  areaClassName,
  marked,
  onOpenFlower,
  onOpenFile,
  onPointFile,
}: {
  readonly bloom: Bloom;
  readonly place: Place;
  readonly file: number | null;
  readonly found: ReadonlySet<number> | null;
  /** Files a person chose to light up, such as from an `Answer`. */
  readonly picked: ReadonlySet<number> | null;
  /** Files that are gone, each with one that grew next to it. */
  readonly fallen?: readonly (number | null)[];
  /** What a change to the open file reaches, instead of its own imports. */
  readonly spread: Spread | null;
  /** `null` gives petals the colours of their flower. */
  readonly dye: Dye | null;
  /** For flowers that are only there to look at. */
  readonly mood?: Mood | null;
  readonly label: string;
  /** Fewer, smaller labels and no neighbouring flowers. */
  readonly compact: boolean;
  readonly areaClassName: string;
  /** A file somebody points at next to the picture; its petal lights up. */
  readonly marked: number | null;
  readonly onOpenFlower: (garden: Place, flower: GardenFlower) => void;
  readonly onOpenFile: (file: number) => void;
  /** The petal under the mouse changed. */
  readonly onPointFile: (file: number | null) => void;
}): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Stage | null>(null);
  const events = useRef({ onOpenFlower, onOpenFile, onPointFile });
  useLayoutEffect(() => {
    events.current = { onOpenFlower, onOpenFile, onPointFile };
  });

  // The stage lives as long as the repository; everything else is told to it.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    // A browser can refuse to draw. Everything else on the page works without the picture.
    if (canvas === null || canvas.getContext('2d') === null) return undefined;
    const stage = new Stage(canvas, bloom, () => events.current);
    stageRef.current = stage;
    (canvas as HTMLCanvasElement & { __gitgBloom?: Stage }).__gitgBloom = stage;

    const motion = globalThis.matchMedia(REDUCED_MOTION);
    const onMotion = (): void => stage.setStill(motion.matches);
    onMotion();
    motion.addEventListener('change', onMotion);
    // Text on a canvas does not redraw itself when its font arrives.
    const onFonts = (): void => stage.refresh();
    document.fonts.addEventListener('loadingdone', onFonts);
    return () => {
      motion.removeEventListener('change', onMotion);
      document.fonts.removeEventListener('loadingdone', onFonts);
      stage.destroy();
      delete (canvas as HTMLCanvasElement & { __gitgBloom?: Stage }).__gitgBloom;
      stageRef.current = null;
    };
  }, [bloom]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stage has to be measured again.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const area = areaRef.current;
    if (canvas === null || area === null) return undefined;
    const measure = (): void => {
      const outer = canvas.getBoundingClientRect();
      const inner = area.getBoundingClientRect();
      stageRef.current?.resize({
        width: outer.width,
        height: outer.height,
        ratio: Math.min(MAX_RATIO, globalThis.devicePixelRatio || 1),
        compact,
        area: {
          x: inner.left - outer.left,
          y: inner.top - outer.top,
          width: inner.width,
          height: inner.height,
        },
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    observer.observe(area);
    return () => observer.disconnect();
  }, [bloom, compact]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stage needs the colours again.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas !== null) stageRef.current?.setTheme(readTheme(canvas, theme === 'dark'));
  }, [bloom, theme]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stage has to be told again.
  useEffect(() => {
    stageRef.current?.setMarked(marked);
  }, [bloom, marked]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stage needs its first scene.
  useEffect(() => {
    stageRef.current?.show({ place, file, found, picked, fallen, spread, dye, mood });
  }, [bloom, place, file, found, picked, fallen, spread, dye, mood]);

  const pointOf = (event: {
    target: EventTarget | null;
    clientX: number;
    clientY: number;
    nativeEvent: { offsetX: number; offsetY: number };
  }): Point => {
    if (event.target === canvasRef.current) {
      return { x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY };
    }
    const box = canvasRef.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        data-bloom-place={place.trail.join('.')}
        data-bloom-flowers={place.garden?.flowers.length ?? 1}
        className="bloom-canvas absolute inset-0 size-full"
        onPointerMove={(event) => {
          // A finger has no hover: a tap would leave the lens stuck where it was.
          if (event.pointerType !== 'touch') stageRef.current?.setPointer(pointOf(event));
        }}
        onPointerLeave={() => stageRef.current?.setPointer(null)}
        onClick={(event) => stageRef.current?.tap(pointOf(event))}
      />
      <div ref={areaRef} aria-hidden="true" className={`pointer-events-none ${areaClassName}`} />
    </>
  );
}
