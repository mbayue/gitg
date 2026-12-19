import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useThemeStore } from '@/modules/theme';

export function Wordmark(): ReactNode {
  return (
    <span translate="no" className="text-xl font-bold tracking-tight text-[var(--fg)]">
      git<span className="text-[var(--brand-mark)]">g</span>
    </span>
  );
}

export function ThemeToggle(): ReactNode {
  const theme = useThemeStore((state) => state.theme);
  const toggleTheme = useThemeStore((state) => state.toggleTheme);
  return (
    <button
      type="button"
      onClick={toggleTheme}
      className="h-11 min-w-11 shrink-0 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--chrome)] px-3.5 text-[var(--fg)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
    >
      {theme === 'dark' ? 'Light' : 'Dark'}
      <span className="sr-only"> theme</span>
    </button>
  );
}

export function SiteHeader(): ReactNode {
  return (
    <header className="absolute inset-x-0 top-0 z-30 pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between px-4 sm:px-6">
        <Link to="/" className="rounded-sm bg-transparent p-0" aria-label="gitg home">
          <Wordmark />
        </Link>
        <ThemeToggle />
      </div>
    </header>
  );
}
