import { CatchBoundary } from '@tanstack/react-router';
import { type ComponentType, lazy, type ReactNode, Suspense } from 'react';
import { useShellMode } from '@/app/shell-mode';
import { isBloomOn } from '@/modules/bloom/setting';

/**
 * Chooses between Bloom's screens (ADR 0013) and those from before it, which
 * stay for `?bloom=off` until they are removed (ticket #97).
 */

const loadScreens = () => import('./routes/bloom/screens');
type Screens = Awaited<ReturnType<typeof loadScreens>>;

/**
 * Starts the download that most visitors need at once, without waiting for the
 * first drawing. A failed one is asked for again, and reported, where a screen
 * needs it.
 */
export function preloadBloom(): void {
  if (isBloomOn()) loadScreens().catch(() => undefined);
}

/** The same component for one screen in both designs, with the same props. */
export function inBloom<Props extends object>(
  Today: ComponentType<Props>,
  pick: (screens: Screens) => ComponentType<Props>,
): (props: Props) => ReactNode {
  const Bloom = lazy(async () => ({ default: pick(await loadScreens()) }));
  return function ScreenInBloom(props: Props): ReactNode {
    if (!isBloomOn()) return <Today {...props} />;
    return (
      <CatchBoundary
        getResetKey={() => 'bloom'}
        // Without the download, the words of today's screen still say what to do.
        errorComponent={() => (
          <TodayShell>
            <Today {...props} />
          </TodayShell>
        )}
      >
        <Suspense fallback={<BloomWait>Loading…</BloomWait>}>
          <Bloom {...props} />
        </Suspense>
      </CatchBoundary>
    );
  };
}

function TodayShell({ children }: { readonly children: ReactNode }): ReactNode {
  useShellMode('sky');
  return children;
}

/** The page before anything has grown, in its colours. It needs no download of its own. */
export function BloomWait({ children }: { readonly children: ReactNode }): ReactNode {
  useShellMode('workbench');
  return (
    <main
      id="main"
      tabIndex={-1}
      className="grid min-h-dvh place-items-center bg-[var(--bloom-bg)] p-6 font-[Figtree_Variable,Figtree,system-ui] font-medium text-[var(--bloom-ink)]"
    >
      <p role="status">{children}</p>
    </main>
  );
}
