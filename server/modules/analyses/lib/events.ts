import { sql } from 'drizzle-orm';
import type { AnalysisStage } from './model';

/** The minimal executor shape shared by the pool and a Drizzle transaction. */
export interface StageExecutor {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}

export interface ReportStageInput {
  readonly analysisId: string;
  readonly stage: AnalysisStage;
  readonly progress: number;
  readonly message?: string | null;
}

/**
 * The single stage-reporting function: appends one `analysis_events` row with
 * the next per-analysis `seq`. A later SSE ticket adds the `pg_notify` here,
 * inside the same transaction, so every stage fans out live.
 */
export async function reportStage(executor: StageExecutor, input: ReportStageInput): Promise<void> {
  await executor.execute(sql`
    INSERT INTO analysis_events (analysis_id, seq, stage, progress, message)
    VALUES (
      ${input.analysisId},
      (SELECT COALESCE(MAX(seq), 0) + 1 FROM analysis_events WHERE analysis_id = ${input.analysisId}),
      ${input.stage},
      ${input.progress},
      ${input.message ?? null}
    )
  `);
}
