import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { z } from 'zod';
import { useCredentialStore } from '@/modules/credential';
import { SkyCanvas } from '@/modules/sky';
import { AnalysisScreen } from './routes/analysis-screen';
import { EntryScreen } from './routes/entry-screen';
import { NotFoundScreen } from './routes/not-found-screen';
import { ShellModeProvider, useShellModeValue } from './shell-mode';
import { SiteHeader } from './site-header';

/**
 * Two screens: the entry screen at `/` and one analysis address that shows
 * progress, summary or an error state depending on the stored analysis. Every
 * address renders the shared header over the animated sky, and the router owns
 * the URL.
 *
 * Each screen owns its entrance stagger through the motion module's public
 * primitives, so the shell stays a plain frame.
 */
function ShellFrame(): ReactNode {
  const mode = useShellModeValue();

  return (
    <>
      {mode !== 'workbench' && <SkyCanvas />}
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
  repo: z.string().optional().catch(undefined),
  ref: z.string().optional().catch(undefined),
});

const rootRoute = createRootRoute({ component: Shell });

const entryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: entrySearchSchema,
  component: EntryScreen,
});

const workspaceSearchSchema = z.object({
  view: z.enum(['graph', 'summary']).optional().catch(undefined),
  node: z.string().optional().catch(undefined),
  kinds: z.string().optional().catch(undefined),
  classes: z.string().optional().catch(undefined),
  colorBy: z.enum(['community', 'complexity']).optional().catch(undefined),
  sizeBy: z.enum(['imports', 'complexity']).optional().catch(undefined),
});

const analysisRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/analyses/$analysisId',
  validateSearch: workspaceSearchSchema,
  component: AnalysisScreen,
});

const notFoundRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  component: NotFoundScreen,
});

const routeTree = rootRoute.addChildren([entryRoute, analysisRoute, notFoundRoute]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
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
  queryClient.removeQueries({
    queryKey: ['analysis'],
    predicate: (query) => query.queryKey[2] !== state.epoch,
  });
});

export function App(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
