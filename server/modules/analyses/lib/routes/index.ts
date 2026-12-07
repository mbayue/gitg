import type { AnyElysia } from 'elysia';
import type { AnalysisService } from '../service';
import { registerAnalyzeRoute } from './analyze-route';
import { registerCancelAnalysisRoute } from './cancel-route';
import { registerAnalysisEventsRoute } from './events-route';
import { registerGetAnalysisRoute } from './get-analysis-route';
import { registerGraphRoute } from './graph-route';

export interface AnalysisRoutesOptions {
  readonly analysisService: AnalysisService;
}

type AnalysisRouteRegistrar = (app: AnyElysia, options: AnalysisRoutesOptions) => AnyElysia;

/**
 * The one route registry. Every analysis route lives in its own file and is
 * added here with a single line, so later tickets add one file plus one line.
 */
export const ANALYSIS_ROUTE_REGISTRATIONS: readonly AnalysisRouteRegistrar[] = [
  registerAnalyzeRoute,
  registerGetAnalysisRoute,
  registerCancelAnalysisRoute,
  registerAnalysisEventsRoute,
  registerGraphRoute,
];

export function registerAnalysisRoutes<const App extends AnyElysia>(
  app: App,
  options: AnalysisRoutesOptions,
): App {
  let composed: AnyElysia = app;
  for (const register of ANALYSIS_ROUTE_REGISTRATIONS) {
    composed = register(composed, options);
  }
  return composed as App;
}
