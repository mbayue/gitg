import { create } from 'zustand';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'gitg-theme';

const THEME_COLORS: Record<Theme, string> = {
  light: '#e9f4ee',
  dark: '#040d14',
};

/**
 * Reads the saved theme. `null` means "follow the system setting"; only the
 * theme choice itself is ever persisted, never a credential.
 */
export function readStoredTheme(): Theme | null {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : null;
  } catch {
    return null;
  }
}

export function systemTheme(): Theme {
  const query = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  return query?.matches === true ? 'dark' : 'light';
}

function initialTheme(): Theme {
  return readStoredTheme() ?? systemTheme();
}

/**
 * Applies the theme to the document. The inline script in `index.html` already
 * did this before first paint; this keeps the DOM in step after a toggle.
 */
function applyTheme(theme: Theme): void {
  const root = globalThis.document?.documentElement;
  if (root === undefined) return;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  globalThis.document
    ?.querySelector?.('meta[name="theme-color"]')
    ?.setAttribute('content', THEME_COLORS[theme]);
}

export interface ThemeState {
  readonly theme: Theme;
  readonly followSystem: boolean;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  theme: initialTheme(),
  followSystem: readStoredTheme() === null,
  setTheme: (theme) => {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, theme);
    } catch {
      // A blocked storage backend must never break the toggle.
    }
    applyTheme(theme);
    set({ theme, followSystem: false });
  },
  toggleTheme: () => {
    const next: Theme = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },
}));

/** Keeps an unset theme following the system setting as it changes. */
export function watchSystemTheme(): () => void {
  const query = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  if (query === undefined) return () => undefined;

  const onChange = (): void => {
    const state = useThemeStore.getState();
    if (!state.followSystem) return;
    const theme = systemTheme();
    applyTheme(theme);
    useThemeStore.setState({ theme });
  };

  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
