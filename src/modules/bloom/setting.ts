/**
 * The hidden setting that opens Bloom while it is being built (Spec #87).
 *
 * `?bloom=on` and `?bloom=off` in any address switch it for this browser. This
 * file is its own small entry point: the screens that read the setting must not
 * pull the drawing code into the bundle everyone downloads.
 */

const STORAGE_KEY = 'gitg-bloom';
const PARAM = 'bloom';

/** Keeps the choice for this page when the browser refuses to store it. */
let current: boolean | null = null;

function readStored(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function isBloomOn(): boolean {
  current ??= readStored();
  return current;
}

export function setBloom(on: boolean): void {
  current = on;
  try {
    if (on) globalThis.localStorage?.setItem(STORAGE_KEY, 'on');
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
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
  const url = new URL(address);
  const choice = url.searchParams.get(PARAM);
  if (choice === null) return null;
  if (choice === 'on' || choice === 'off') setBloom(choice === 'on');
  url.searchParams.delete(PARAM);
  return url.pathname + url.search + url.hash;
}
