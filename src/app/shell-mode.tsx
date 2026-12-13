import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';

/**
 * Tracks whether the app shell renders the decorative dithered sky (`'sky'`,
 * used on entry, progress, stopped, unavailable, and 404 screens) or the
 * edge-to-edge architectural workbench (`'workbench'`, used once an analysis
 * is ready).
 */
export type ShellMode = 'sky' | 'workbench';

interface ShellModeContextValue {
  readonly mode: ShellMode;
  readonly setMode: (mode: ShellMode) => void;
}

const ShellModeContext = createContext<ShellModeContextValue | null>(null);

export function ShellModeProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const [mode, setMode] = useState<ShellMode>('sky');
  const value = useMemo(() => ({ mode, setMode }), [mode]);
  return <ShellModeContext.Provider value={value}>{children}</ShellModeContext.Provider>;
}

export function useShellModeValue(): ShellMode {
  return useContext(ShellModeContext)?.mode ?? 'sky';
}

export function useShellMode(mode: ShellMode): void {
  const ctx = useContext(ShellModeContext);
  useLayoutEffect(() => {
    if (ctx === null) return undefined;
    ctx.setMode(mode);
    return () => ctx.setMode('sky');
  }, [ctx, mode]);
}
