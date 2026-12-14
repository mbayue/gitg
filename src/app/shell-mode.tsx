import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';

/**
 * Tracks whether the app shell renders the decorative dithered sky with the
 * site header (`'sky'`, used on entry, progress, stopped, unavailable, and 404
 * screens), the sky backdrop without the site header (`'sky-only'`, used when
 * a screen provides its own header), or the edge-to-edge architectural
 * workbench with neither sky nor site header (`'workbench'`, used on the graph
 * view).
 */
export type ShellMode = 'sky' | 'sky-only' | 'workbench';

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
