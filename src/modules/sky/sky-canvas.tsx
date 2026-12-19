import { type ReactNode, useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '@/modules/motion';
import { useThemeStore } from '@/modules/theme';
import { createSkyEngine, documentVisibility, type SkyEngine } from './engine';
import { currentSkyLift, onSkyLift } from './lift';

/**
 * The animated sky behind every screen. Decoration only: it is hidden from
 * assistive technology, never intercepts input and never carries meaning. It
 * reads the theme, pauses while the tab is hidden, draws one still frame under
 * reduced motion, and uses a coarser pixel grid on phones.
 */
export function SkyCanvas(): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<SkyEngine | null>(null);
  const theme = useThemeStore((state) => state.theme);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [initialViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const usedInitialViewportRef = useRef(false);

  useEffect(() => {
    const query = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (query === undefined) return undefined;
    const onChange = (): void => setReducedMotion(query.matches);
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return undefined;

    const viewport = usedInitialViewportRef.current
      ? { width: window.innerWidth, height: window.innerHeight }
      : initialViewport;
    usedInitialViewportRef.current = true;

    const engine = createSkyEngine({
      canvas,
      viewport,
      theme: useThemeStore.getState().theme,
      reducedMotion,
      lift: currentSkyLift(),
      visibility: documentVisibility(),
    });
    engineRef.current = engine;
    engine.start();
    const stopLift = onSkyLift((lift) => engine.setLift(lift));

    let lastViewport = viewport;
    let resizeTimer: number | undefined;
    const syncViewport = (): void => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      if (width === lastViewport.width && height === lastViewport.height) return;
      lastViewport = { width, height };
      engine.resize(lastViewport);
    };
    const onResize = (): void => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(syncViewport, 120);
    };
    window.addEventListener('resize', onResize);
    // Reconcile viewport changes between the render snapshot and listener attachment.
    onResize();

    return () => {
      clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      stopLift();
      engine.stop();
      engineRef.current = null;
    };
  }, [reducedMotion, initialViewport]);

  useEffect(() => {
    // A live theme change repaints the next frame; it never restarts the scene.
    engineRef.current?.setTheme(theme);
  }, [theme]);

  return (
    <canvas
      ref={canvasRef}
      tabIndex={-1}
      aria-hidden="true"
      data-testid="sky"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full [image-rendering:pixelated]"
    />
  );
}
