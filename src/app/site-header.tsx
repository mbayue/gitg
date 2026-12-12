import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useThemeStore } from '@/modules/theme';

/**
 * The one header every screen shares: the brand (a link home) and the working
 * Light/Dark toggle. It sits above the sky and the content, never inside a card.
 */
export function SiteHeader(): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const toggleTheme = useThemeStore((state) => state.toggleTheme);

  return (
    <header className="absolute inset-x-0 top-0 z-30">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between px-4 sm:px-6">
        <Link
          to="/"
          className="rounded-sm bg-transparent p-0 text-xl font-bold tracking-tight text-[var(--fg)]"
          aria-label="gitg home"
        >
          git<span className="text-[var(--brand-mark)]">g</span>
        </Link>
        <button
          type="button"
          onClick={toggleTheme}
          className="h-11 min-w-11 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--chrome)] px-3.5 text-[var(--fg)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
        >
          {theme === 'dark' ? 'Light' : 'Dark'}
          <span className="sr-only"> theme</span>
        </button>
      </div>
    </header>
  );
}
