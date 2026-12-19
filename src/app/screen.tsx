import { type ReactNode, useEffect, useState } from 'react';

/** The one-screen layout the `fit:` Tailwind variant enables (see tokens.css). */
const FIT_QUERY = '(min-width: 64rem) and (min-height: 47.5rem)';

/**
 * Whether the current window has the tall desktop layout. Used where a panel
 * must be docked beside the content instead of covering it as a sheet.
 */
export function useFitLayout(): boolean {
  const [matches, setMatches] = useState(() => globalThis.matchMedia?.(FIT_QUERY).matches === true);

  useEffect(() => {
    const query = globalThis.matchMedia?.(FIT_QUERY);
    if (query === undefined) return;
    const onChange = (event: MediaQueryListEvent): void => setMatches(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  return matches;
}

/**
 * The shared screen frame: a centred content column on top of the sky, with the
 * design reference's page padding at desktop and at 390x844.
 */
export function Screen({
  children,
  width = 'narrow',
  heading,
  fit = false,
  align = 'center',
}: {
  readonly children: ReactNode;
  readonly width?: 'narrow' | 'mid' | 'wide';
  /** Accessible name for the screen, applied to the region landmark. */
  readonly heading?: string;
  /**
   * On a tall desktop window the screen fills exactly the viewport, so the page
   * itself never scrolls and long content scrolls inside its own panels.
   */
  readonly fit?: boolean;
  /**
   * Anchor content near the top when asynchronous sections load below the fold
   * (such as recent analyses), preventing vertical re-centering layout shifts.
   */
  readonly align?: 'center' | 'top';
}): ReactNode {
  const maxWidth =
    width === 'wide' ? 'max-w-[1100px]' : width === 'mid' ? 'max-w-[720px]' : 'max-w-[680px]';
  const alignment = width === 'narrow' ? 'text-center' : 'text-left';
  const placement = fit
    ? 'place-items-center pt-20 fit:h-dvh fit:min-h-0 fit:place-items-stretch fit:justify-items-center fit:pb-6'
    : align === 'top'
      ? 'place-items-start justify-items-center pt-24 pb-28 sm:pt-[clamp(6rem,13vh,9.5rem)]'
      : 'place-items-center pt-20 pb-28';

  return (
    <main
      id="main"
      tabIndex={-1}
      className={`relative z-10 grid min-h-screen px-4 sm:px-6 ${placement}`}
    >
      <section
        className={`w-full ${maxWidth} ${alignment} ${fit ? 'fit:flex fit:min-h-0 fit:flex-col' : ''}`}
        aria-label={heading}
      >
        {children}
      </section>
    </main>
  );
}

/** A solid card on top of the sky, as in the design reference. */
export function Card({
  children,
  padded = true,
  className = '',
}: {
  readonly children: ReactNode;
  readonly padded?: boolean;
  /** Extra layout classes, such as the one-screen panel layout. */
  readonly className?: string;
}): ReactNode {
  return (
    <div
      className={`rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card)] text-[var(--card-ink)] shadow-[var(--shadow)] ${
        padded ? 'p-4 sm:p-6' : 'px-2.5 pt-2.5 pb-1'
      } ${className}`}
    >
      {children}
    </div>
  );
}
