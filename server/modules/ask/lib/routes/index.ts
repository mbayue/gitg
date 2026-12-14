import type { AnyElysia } from 'elysia';
import type { AskService } from '../service';
import { registerAskRoute } from './ask-route';

export interface AskRoutesOptions {
  readonly askService: AskService;
  readonly trustProxy?: boolean;
}

type AskRouteRegistrar = (app: AnyElysia, options: AskRoutesOptions) => AnyElysia;

/**
 * The Ask route registry. Later slices add one file and one line here.
 */
export const ASK_ROUTE_REGISTRATIONS: readonly AskRouteRegistrar[] = [registerAskRoute];

export function registerAskRoutes<const App extends AnyElysia>(
  app: App,
  options: AskRoutesOptions,
): App {
  let composed: AnyElysia = app;
  for (const register of ASK_ROUTE_REGISTRATIONS) {
    composed = register(composed, options);
  }
  return composed as App;
}
