/**
 * The way back to the design before Bloom, for as long as its code is here
 * (Spec #87, ticket #97). Everyone gets Bloom.
 *
 * `?bloom=off` and `?bloom=on` in any address switch it for this browser. This
 * file is its own small entry point: the screens that read the setting must not
 * pull the drawing code into the first download.
 */

const STORAGE_KEY = 'gitg-bloom';
const PARAM = 'bloom';

/** Keeps the choice for this page when the browser refuses to store it. */
let current: boolean | null = null;

function readStored(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function isBloomOn(): boolean {
  current ??= readStored();
  return current;
}

export function setBloom(on: boolean): void {
  current = on;
  try {
    if (on) globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, 'off');
  } catch {
    // A blocked storage backend only means the choice ends with this page.
  }
}

/**
 * Applies `?bloom=on|off` and returns the address without it, so a link copied
 * later does not switch the setting for someone else. `null` means the address
 * says nothing about it. Any other value is ignored, but still removed.
 */
export function takeBloomSetting(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const choice = url.searchParams.get(PARAM);
  if (choice === null) return null;
  if (choice === 'on' || choice === 'off') setBloom(choice === 'on');
  url.searchParams.delete(PARAM);
  // Collapse leading slashes so `https://host//other.com?bloom=on` never becomes protocol-relative.
  const pathname = url.pathname.replace(/^\/{2,}/, '/');
  return pathname + url.search + url.hash;
}
