import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  defaultStringifySearch,
  lazyRouteComponent,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { z } from 'zod/v4-mini';
import { useCredentialStore } from '@/modules/credential';
import { SkyCanvas } from '@/modules/sky';
import { inBloom } from './bloom-screens';
import { EntryScreen } from './routes/entry-screen';
import { NotFoundScreen } from './routes/not-found-screen';
import { ShellModeProvider, useShellModeValue } from './shell-mode';
import { SiteHeader } from './site-header';
import { workspaceSearchSchema } from './workspace-search';

function ShellFrame(): ReactNode {
  const mode = useShellModeValue();

  return (
    <>
      {mode !== 'workbench' && <SkyCanvas />}
      {mode === 'sky' && (
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[var(--radius-sm)] focus:border focus:border-[var(--card-line)] focus:bg-[var(--card-solid)] focus:px-3.5 focus:py-2.5 focus:text-sm focus:font-medium focus:text-[var(--card-ink)] focus:shadow-[var(--shadow)]"
        >
          Skip to content
        </a>
      )}
      {mode === 'sky' && <SiteHeader />}
      <Outlet />
    </>
  );
}

function Shell(): ReactNode {
  return (
    <ShellModeProvider>
      <ShellFrame />
    </ShellModeProvider>
  );
}

/**
 * Search parameters the entry screen accepts. A value of the wrong shape is dropped
 * instead of failing the route, so a malformed link still opens the empty form.
 * A prefilled link only fills the form; it never starts an analysis.
 */
const entrySearchSchema = z.object({
  repo: z.catch(z.optional(z.string()), undefined),
  ref: z.catch(z.optional(z.string()), undefined),
});

const rootRoute = createRootRoute({ component: Shell });

const entryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: entrySearchSchema,
  component: inBloom(EntryScreen, (screens) => screens.BloomHome),
});

const analysisRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/analyses/$analysisId',
  validateSearch: workspaceSearchSchema,
  component: lazyRouteComponent(() => import('./routes/analysis-screen'), 'AnalysisScreen'),
});

// The parent owns the workspace so switching views preserves the graph store.
const repositoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/$owner/$repo',
  validateSearch: workspaceSearchSchema,
  component: lazyRouteComponent(() => import('./routes/repository-screen'), 'RepositoryScreen'),
});
const graphRoute = createRoute({ getParentRoute: () => repositoryRoute, path: 'graph' });
const commitRoute = createRoute({ getParentRoute: () => repositoryRoute, path: 'commit/$sha' });
const commitGraphRoute = createRoute({ getParentRoute: () => commitRoute, path: 'graph' });

const notFoundRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  component: inBloom(NotFoundScreen, (screens) => screens.BloomNotFound),
});

const routeTree = rootRoute.addChildren([
  entryRoute,
  analysisRoute,
  repositoryRoute.addChildren([graphRoute, commitRoute.addChildren([commitGraphRoute])]),
  notFoundRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  stringifySearch: (search) =>
    defaultStringifySearch(search).replace(/([?&](?:node|trace)=)[^&]*/g, (value) =>
      value.replaceAll('%2F', '/'),
    ),
});

declare module '@tanstack/react-router' {
  interface HistoryState {
    afterAnalysis?: 'latest' | 'commit';
    /** The flowers a person went into in Bloom; some have no folder to name in the address. */
    bloomTrail?: readonly number[];
    /** The import list used to open this file in Bloom. */
    bloomTab?: 'in' | 'out';
    /** The flower a person looks into while Bloom shows a `Blast radius`. */
    bloomLook?: readonly number[];
    /** Ask is open in Bloom. It stays out of the address, like every `Question`. */
    bloomAsk?: boolean;
  }
  interface Register {
    router: typeof router;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Analysis data is server truth that changes while a job runs: refetch on
      // focus, retry once on a transient read failure.
      staleTime: 5_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
    // Creating an analysis is a mutation that spends quota, so never retry it.
    mutations: { retry: 0 },
  },
});

// A credential change removes everything fetched under an older epoch, not just
// hides it. Living next to the client means it works on every screen.
useCredentialStore.subscribe((state, previous) => {
  if (state.epoch === previous.epoch) return;
  for (const key of ['analysis', 'analysis-graph', 'analysis-file', 'repository', 'revisions']) {
    queryClient.removeQueries({
      queryKey: [key],
      predicate: (query) => query.queryKey[2] !== state.epoch,
    });
  }
});

export function App(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
