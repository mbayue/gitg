import type { AnyElysia } from 'elysia';
import type { AnalyzeQuotaGate } from '../analyze-quota';
import type { AnalysisService } from '../service';
import { registerAnalysisFileRoute } from './analysis-file-route';
import { registerAnalysisGraphRoute } from './analysis-graph-route';
import { registerAnalyzeRoute } from './analyze-route';
import { registerCancelAnalysisRoute } from './cancel-route';
import { registerAnalysisEventsRoute } from './events-route';
import { registerGetAnalysisRoute } from './get-analysis-route';
import { registerGetRepositoryRoute } from './get-repository-route';
import { registerGraphRoute } from './graph-route';
import { registerListRepositoriesRoute } from './list-repositories-route';

export interface AnalysisRoutesOptions {
  readonly analysisService: AnalysisService;
  /** Stricter per-IP analyze quota, sharing the global rate-limit store. */
  readonly analyzeQuota?: AnalyzeQuotaGate;
  /** Trust forwarded client-IP headers for quota and stream identity. */
  readonly trustProxy?: boolean;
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
  registerAnalysisGraphRoute,
  registerAnalysisFileRoute,
  registerListRepositoriesRoute,
  registerGetRepositoryRoute,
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
