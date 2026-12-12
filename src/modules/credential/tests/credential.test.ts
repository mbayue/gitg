import { beforeEach, describe, expect, it } from 'bun:test';
import { currentToken, useCredentialStore } from '@/modules/credential';

const STORAGE_CALLS: string[] = [];

/** Every storage API the token store might reach for, instrumented. */
function installStorageSpies(): void {
  STORAGE_CALLS.length = 0;
  const record = (name: string) => () => {
    STORAGE_CALLS.push(name);
    return null;
  };

  const localStorageLike = {
    getItem: record('localStorage.getItem'),
    setItem: record('localStorage.setItem'),
    removeItem: record('localStorage.removeItem'),
    clear: record('localStorage.clear'),
    key: record('localStorage.key'),
    length: 0,
  };
  const sessionStorageLike = { ...localStorageLike, getItem: record('sessionStorage.getItem') };

  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageLike,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: sessionStorageLike,
    configurable: true,
  });
}

beforeEach(() => {
  installStorageSpies();
  useCredentialStore.getState().clearToken();
});

describe('credential store', () => {
  it('starts anonymous with epoch 0 and no token', () => {
    const state = useCredentialStore.getState();

    expect(state.epoch).toBe(0);
    expect(state.hasToken).toBe(false);
    expect(currentToken()).toBeNull();
  });

  it('keeps the token in memory and changes the epoch on every change', () => {
    const first = useCredentialStore.getState().epoch;
    useCredentialStore.getState().setToken('ghp_first');
    const afterFirst = useCredentialStore.getState();

    expect(currentToken()).toBe('ghp_first');
    expect(afterFirst.hasToken).toBe(true);
    expect(afterFirst.epoch).not.toBe(first);

    useCredentialStore.getState().setToken('ghp_second');
    const afterSecond = useCredentialStore.getState();

    expect(afterSecond.epoch).not.toBe(afterFirst.epoch);
    expect(currentToken()).toBe('ghp_second');

    useCredentialStore.getState().clearToken();
    const afterClear = useCredentialStore.getState();

    expect(afterClear.epoch).not.toBe(afterSecond.epoch);
    expect(afterClear.hasToken).toBe(false);
    expect(currentToken()).toBeNull();
  });

  it('does not change the epoch when the token is unchanged', () => {
    useCredentialStore.getState().setToken('ghp_same');
    const epoch = useCredentialStore.getState().epoch;

    useCredentialStore.getState().setToken('ghp_same');

    expect(useCredentialStore.getState().epoch).toBe(epoch);
  });

  it('never writes the token to any storage', () => {
    useCredentialStore.getState().setToken('ghp_secret_value');
    useCredentialStore.getState().setToken('ghp_other_secret');
    useCredentialStore.getState().clearToken();

    expect(STORAGE_CALLS).toEqual([]);
  });

  it('never exposes the token through the serializable state', () => {
    useCredentialStore.getState().setToken('ghp_hidden');

    const serialized = JSON.stringify(useCredentialStore.getState());

    expect(serialized).not.toContain('ghp_hidden');
  });
});
