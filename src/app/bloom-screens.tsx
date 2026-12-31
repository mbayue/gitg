import { CatchBoundary } from '@tanstack/react-router';
import { type ComponentType, lazy, type ReactNode, Suspense } from 'react';
import { useShellMode } from '@/app/shell-mode';
import { isBloomOn } from '@/modules/bloom/setting';

/**
 * Chooses between today's screens and those of Bloom (ADR 0013). Bloom's are
 * only downloaded when the hidden setting is on.
 */

const loadScreens = () => import('./routes/bloom/screens');
type Screens = Awaited<ReturnType<typeof loadScreens>>;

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

/** The colour of the page before anything has grown. It needs no download of its own. */
export function BloomWait({ children }: { readonly children: ReactNode }): ReactNode {
  useShellMode('workbench');
  return (
    <main
      id="main"
      tabIndex={-1}
      className="grid min-h-dvh place-items-center bg-[var(--bloom-bg)] p-6 text-[var(--bloom-ink)]"
    >
      <p role="status">{children}</p>
    </main>
  );
}
