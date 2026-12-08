import type { GraphBuildPhase } from '../context';
import { buildCapReportPhase } from './cap-report-phase';
import { buildCommunityPhase } from './community-phase';
import { buildDependsOnPhase, collectDependsOnPhase } from './depends-on-phase';
import { buildEdgePhase } from './edge-phase';
import { buildImportsPhase } from './imports-phase';
import { buildNodeMetricsPhase } from './node-metrics-phase';
import { serializePhase } from './serialize-phase';
import { buildTreePhase } from './tree-phase';

/**
 * Ordered graph build phases. Adding a capability means adding one phase file
 * and one line here, in dependency order: nodes/tree → edges → node metrics →
 * communities → cap report → serialize.
 */
export const GRAPH_BUILD_PHASES: readonly GraphBuildPhase[] = [
  buildTreePhase,
  buildEdgePhase,
  collectDependsOnPhase,
  buildImportsPhase,
  buildDependsOnPhase,
  buildNodeMetricsPhase,
  buildCommunityPhase,
  buildCapReportPhase,
  serializePhase,
];
