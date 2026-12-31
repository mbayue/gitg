import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { useShellMode } from '@/app/shell-mode';
import { useThemeStore } from '@/modules/theme';
import '@/styles/bloom.css';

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

/** The browser's own bars take the page colour, and get today's back afterwards. */
function useThemeColor(): void {
  const theme = useThemeStore((state) => state.theme);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the token changes with the theme.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    const read = (token: string): string =>
      getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    const color = read('--bloom-bg');
    if (color !== '') meta?.setAttribute('content', color);
    return () => {
      const siteColor = read('--bg');
      if (siteColor !== '') meta?.setAttribute('content', siteColor);
    };
  }, [theme]);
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
  useShellMode('workbench');
  useThemeColor();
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
