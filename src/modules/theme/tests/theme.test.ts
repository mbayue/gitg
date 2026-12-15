import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readStoredTheme, systemTheme, useThemeStore, watchSystemTheme } from '@/modules/theme';

interface FakeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  key(index: number): string | null;
  readonly length: number;
}

const writes: Array<[string, string]> = [];
let stored: string | null = null;

function installStorage(): void {
  writes.length = 0;
  const storage: FakeStorage = {
    getItem: (key) => (key === 'gitg-theme' ? stored : null),
    setItem: (key, value) => {
      writes.push([key, value]);
      if (key === 'gitg-theme') stored = value;
    },
    removeItem: (key) => {
      if (key === 'gitg-theme') stored = null;
    },
    clear: () => {
      stored = null;
    },
    key: () => null,
    length: 0,
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
}

interface FakeMediaQuery {
  matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
  emit(matches: boolean): void;
}

let mediaListeners: Array<() => void> = [];
let mediaMatches = false;

function installMatchMedia(): void {
  mediaListeners = [];
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: (query: string): FakeMediaQuery => {
      const holder: FakeMediaQuery = {
        matches: query.includes('dark') ? mediaMatches : false,
        addEventListener: (_type, listener) => {
          mediaListeners.push(listener);
        },
        removeEventListener: (_type, listener) => {
          mediaListeners = mediaListeners.filter((candidate) => candidate !== listener);
        },
        emit: (matches) => {
          mediaMatches = matches;
          holder.matches = matches;
          for (const listener of mediaListeners) listener();
        },
      };
      return holder;
    },
  });
}

let themeColorContent = '';

beforeEach(() => {
  stored = null;
  mediaMatches = false;
  themeColorContent = '';
  installStorage();
  installMatchMedia();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      documentElement: { dataset: {} as Record<string, string>, style: {} },
      querySelector: (selector: string) =>
        selector === 'meta[name="theme-color"]'
          ? {
              setAttribute: (name: string, value: string) => {
                if (name === 'content') themeColorContent = value;
              },
            }
          : null,
    },
  });
});

afterEach(() => {
  delete (globalThis as { matchMedia?: unknown }).matchMedia;
});

describe('theme store', () => {
  it('follows the system setting when nothing is saved', () => {
    mediaMatches = true;

    expect(readStoredTheme()).toBeNull();
    expect(systemTheme()).toBe('dark');
  });

  it('remembers an explicit choice, stops following the system and applies it to the document', () => {
    useThemeStore.getState().setTheme('dark');

    expect(writes).toEqual([['gitg-theme', 'dark']]);
    expect(useThemeStore.getState().theme).toBe('dark');
    expect(useThemeStore.getState().followSystem).toBe(false);
    expect(globalThis.document.documentElement.dataset.theme).toBe('dark');
  });

  it('toggles between the two themes', () => {
    useThemeStore.getState().setTheme('light');
    useThemeStore.getState().toggleTheme();
    expect(useThemeStore.getState().theme).toBe('dark');

    useThemeStore.getState().toggleTheme();
    expect(useThemeStore.getState().theme).toBe('light');
  });

  it('stops following the system once a choice is made', () => {
    useThemeStore.setState({ followSystem: true, theme: 'light' });
    const stop = watchSystemTheme();

    mediaMatches = true;
    for (const listener of mediaListeners) listener();
    expect(useThemeStore.getState().theme).toBe('dark');

    useThemeStore.getState().setTheme('light');
    mediaMatches = false;
    for (const listener of mediaListeners) listener();
    expect(useThemeStore.getState().theme).toBe('light');

    stop();
    expect(mediaListeners).toHaveLength(0);
  });

  it('syncs the theme-color meta tag on explicit and system theme changes', () => {
    useThemeStore.getState().setTheme('dark');
    expect(themeColorContent).toBe('#040d14');

    useThemeStore.getState().setTheme('light');
    expect(themeColorContent).toBe('#e9f4ee');

    useThemeStore.setState({ followSystem: true, theme: 'light' });
    const stop = watchSystemTheme();
    mediaMatches = true;
    for (const listener of mediaListeners) listener();
    expect(themeColorContent).toBe('#040d14');
    stop();
  });
});
