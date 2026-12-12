import { create } from 'zustand';

/**
 * The GitHub token lives in this store only: never in a URL, a query key, a
 * log, or any storage. `epoch` is an opaque credential identifier that changes
 * on every token change, so query keys can vary on the credential without ever
 * containing it, and late responses fetched with an old credential can be
 * recognised and dropped.
 */
export interface CredentialState {
  /** Current epoch; `0` is the anonymous credential. */
  readonly epoch: number;
  /** Whether a token is present. The token itself is never exposed here. */
  readonly hasToken: boolean;
  setToken: (token: string) => void;
  clearToken: () => void;
}

const initial = { epoch: 0, hasToken: false } as const;

let token: string | null = null;
let epoch = 0;
let nextEpoch = 1;

/**
 * The single read path for the token. Kept outside the store state so a token
 * can never be serialized by a state dump, a devtools snapshot, or a spread.
 */
export function currentToken(): string | null {
  return token;
}

export const useCredentialStore = create<CredentialState>((set) => ({
  ...initial,
  setToken: (value) => {
    const trimmed = value.trim();
    const previous = token;
    token = trimmed.length === 0 ? null : trimmed;
    if (token === previous) return;
    epoch = token === null ? 0 : nextEpoch++;
    set({ epoch, hasToken: token !== null });
  },
  clearToken: () => {
    if (token === null) return;
    token = null;
    epoch = 0;
    set({ epoch, hasToken: false });
  },
}));
