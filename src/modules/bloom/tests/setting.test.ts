import { afterEach, describe, expect, it } from 'bun:test';
import { isBloomOn, setBloom, takeBloomSetting } from '../setting';

afterEach(() => setBloom(true));

describe('the way back to the design before Bloom', () => {
  it('is Bloom until the address turns it off, and the address can turn it on again', () => {
    expect(isBloomOn()).toBe(true);
    expect(takeBloomSetting('https://gitg.xyz/honojs/hono?bloom=off')).toBe('/honojs/hono');
    expect(isBloomOn()).toBe(false);
    expect(takeBloomSetting('https://gitg.xyz/?bloom=on')).toBe('/');
    expect(isBloomOn()).toBe(true);
  });

  it('keeps the rest of the address', () => {
    expect(takeBloomSetting('https://gitg.xyz/a/b/graph?node=src/a.ts&bloom=on&scope=near#x')).toBe(
      '/a/b/graph?node=src%2Fa.ts&scope=near#x',
    );
  });

  it('leaves an address that does not mention it alone', () => {
    setBloom(false);
    expect(takeBloomSetting('https://gitg.xyz/a/b')).toBeNull();
    expect(isBloomOn()).toBe(false);
  });

  it('ignores a value it does not know', () => {
    expect(takeBloomSetting('https://gitg.xyz/?bloom=maybe')).toBe('/');
    expect(isBloomOn()).toBe(true);
  });

  it('collapses protocol-relative paths and ignores malformed URLs', () => {
    expect(takeBloomSetting('https://gitg.xyz//evil.com?bloom=off')).toBe('/evil.com');
    expect(isBloomOn()).toBe(false);
    expect(takeBloomSetting('not a url')).toBeNull();
  });

  it('persists to localStorage when available and survives a throwing storage backend', () => {
    const store = new Map<string, string>();
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    try {
      setBloom(false);
      expect(store.get('gitg-bloom')).toBe('off');
      setBloom(true);
      expect(store.has('gitg-bloom')).toBe(false);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
        removeItem: () => {
          throw new Error('blocked');
        },
      },
    });
    try {
      setBloom(false);
      expect(isBloomOn()).toBe(false);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });
});
