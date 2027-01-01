import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { useThemeStore } from '@/modules/theme';

/** The flowers move above the words here; `styles/bloom.css` has the same limit. */
export const COMPACT_QUERY = '(max-width: 719px), (max-width: 999px) and (min-height: 521px)';

export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

export function useMediaQuery(queryString: string): boolean {
  const [matches, setMatches] = useState(() => globalThis.matchMedia(queryString).matches);
  useEffect(() => {
    const query = globalThis.matchMedia(queryString);
    const onChange = (): void => setMatches(query.matches);
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [queryString]);
  return matches;
}

/** Every Bloom screen: the name of the site, day or night, and what the screen adds. */
export function BloomFrame({
  head,
  children,
}: {
  /** Links between the name of the site and the colours. */
  readonly head?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const toggleTheme = useThemeStore((state) => state.toggleTheme);
  return (
    <div className="bloom">
      <a href="#main" className="bloom-skip">
        Skip to content
      </a>
      <header className="bloom-head">
        <Link to="/" aria-label="gitg home" translate="no" className="bloom-brand">
          gitg
        </Link>
        {head}
        <button type="button" className="bloom-action" onClick={toggleTheme}>
          {theme === 'dark' ? 'Day' : 'Night'}
          <span className="sr-only"> colours</span>
        </button>
      </header>
      {children}
    </div>
  );
}

/** What the router shows for a screen that broke or could not be downloaded. It draws nothing itself. */
export function BloomBroken(): ReactNode {
  return (
    <BloomFrame>
      {/* On a small screen the words take the place that flowers have elsewhere. */}
      <main
        id="main"
        tabIndex={-1}
        className="bloom-panel top-[calc(var(--bloom-head)+env(safe-area-inset-top)+8px)]"
        data-message=""
      >
        <h1 className="bloom-title">This page didn’t load</h1>
        <p role="alert" className="bloom-lead">
          Something went wrong here. Reload the page to try again.
        </p>
        <button type="button" className="home-go self-start" onClick={() => location.reload()}>
          Reload
        </button>
      </main>
    </BloomFrame>
  );
}

/** The page before anything has grown, in its colours. */
export function BloomWait({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <main
      id="main"
      tabIndex={-1}
      className="grid min-h-dvh place-items-center bg-[var(--bloom-bg)] p-6 font-[Figtree_Variable,Figtree,system-ui] font-medium text-[var(--bloom-ink)]"
    >
      <p role="status">{children}</p>
    </main>
  );
}
