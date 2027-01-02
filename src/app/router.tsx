import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  defaultStringifySearch,
  lazyRouteComponent,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { z } from 'zod/v4-mini';
import { useCredentialStore } from '@/modules/credential';
import { BloomBroken } from './bloom-frame';
import { BloomHome, BloomNotFound } from './routes/bloom/screens';
import { workspaceSearchSchema } from './workspace-search';

/**
 * Search parameters the entry screen accepts. A value of the wrong shape is dropped
 * instead of failing the route, so a malformed link still opens the empty form.
 * A prefilled link only fills the form; it never starts an analysis.
 */
const entrySearchSchema = z.object({
  repo: z.catch(z.optional(z.string()), undefined),
  ref: z.catch(z.optional(z.string()), undefined),
});

const rootRoute = createRootRoute();

const entryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: entrySearchSchema,
  component: BloomHome,
});

const analysisRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/analyses/$analysisId',
  validateSearch: workspaceSearchSchema,
  component: lazyRouteComponent(() => import('./routes/analysis-screen'), 'AnalysisScreen'),
});

// The parent owns the workspace so switching views keeps the flowers.
const repositoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/$owner/$repo',
  validateSearch: workspaceSearchSchema,
  component: lazyRouteComponent(() => import('./routes/repository-screen'), 'RepositoryScreen'),
});
const graphRoute = createRoute({ getParentRoute: () => repositoryRoute, path: 'graph' });
const commitRoute = createRoute({ getParentRoute: () => repositoryRoute, path: 'commit/$sha' });
const commitGraphRoute = createRoute({ getParentRoute: () => commitRoute, path: 'graph' });

// The addresses of a pull request on GitHub: `files`, `commits` and the like open all of it.
const pullRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/$owner/$repo/pull/$number',
  component: lazyRouteComponent(() => import('./routes/pull-screen'), 'PullScreen'),
});
const pullPartRoute = createRoute({ getParentRoute: () => pullRoute, path: '$' });

const notFoundRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  component: BloomNotFound,
});

const routeTree = rootRoute.addChildren([
  entryRoute,
  analysisRoute,
  repositoryRoute.addChildren([graphRoute, commitRoute.addChildren([commitGraphRoute])]),
  pullRoute.addChildren([pullPartRoute]),
  notFoundRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultErrorComponent: BloomBroken,
  stringifySearch: (search) =>
    defaultStringifySearch(search).replace(/([?&](?:node|trace)=)[^&]*/g, (value) =>
      value.replaceAll('%2F', '/'),
    ),
});

declare module '@tanstack/react-router' {
  interface HistoryState {
    afterAnalysis?: 'latest' | 'commit';
    /** Opened from another commit, whose page had the focus. */
    isAnotherCommit?: boolean;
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
  for (const key of [
    'analysis',
    'analysis-graph',
    'analysis-file',
    'repository',
    'revisions',
    'changes',
    'history',
    'repository-file',
  ]) {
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
