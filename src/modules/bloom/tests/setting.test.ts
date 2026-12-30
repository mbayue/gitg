import { afterEach, describe, expect, it } from 'bun:test';
import { isBloomOn, setBloom, takeBloomSetting } from '../setting';

afterEach(() => setBloom(false));

describe('the hidden Bloom setting', () => {
  it('is off until the address turns it on, and the address can turn it off again', () => {
    expect(isBloomOn()).toBe(false);
    expect(takeBloomSetting('https://gitg.xyz/honojs/hono?bloom=on')).toBe('/honojs/hono');
    expect(isBloomOn()).toBe(true);
    expect(takeBloomSetting('https://gitg.xyz/?bloom=off')).toBe('/');
    expect(isBloomOn()).toBe(false);
  });

  it('keeps the rest of the address', () => {
    expect(takeBloomSetting('https://gitg.xyz/a/b/graph?node=src/a.ts&bloom=on&scope=near#x')).toBe(
      '/a/b/graph?node=src%2Fa.ts&scope=near#x',
    );
  });

  it('leaves an address that does not mention it alone', () => {
    setBloom(true);
    expect(takeBloomSetting('https://gitg.xyz/a/b')).toBeNull();
    expect(isBloomOn()).toBe(true);
  });

  it('ignores a value it does not know', () => {
    expect(takeBloomSetting('https://gitg.xyz/?bloom=maybe')).toBe('/');
    expect(isBloomOn()).toBe(false);
  });

  it('collapses protocol-relative paths and ignores malformed URLs', () => {
    expect(takeBloomSetting('https://gitg.xyz//evil.com?bloom=on')).toBe('/evil.com');
    expect(isBloomOn()).toBe(true);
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
      setBloom(true);
      expect(store.get('gitg-bloom')).toBe('on');
      setBloom(false);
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
      setBloom(true);
      expect(isBloomOn()).toBe(true);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });
});
