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
});
