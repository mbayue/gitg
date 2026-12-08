import { sql } from 'drizzle-orm';
import type { AnalysisStage } from './model';

export const ANALYSIS_EVENTS_CHANNEL = 'analysis_events';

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

function readReturnedSeq(result: unknown): number {
  if (typeof result === 'object' && result !== null && 'rows' in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows) && rows.length > 0) {
      const seq = (rows[0] as { seq?: unknown }).seq;
      if (typeof seq === 'number' && Number.isSafeInteger(seq)) return seq;
      if (typeof seq === 'string') {
        const parsed = Number(seq);
        if (Number.isSafeInteger(parsed)) return parsed;
      }
    }
  }
  throw new Error('analysis_events insert did not return a seq');
}

/**
 * The single stage-reporting function: appends one `analysis_events` row with
 * the next per-analysis `seq` and sends the matching `pg_notify` in the same
 * transaction. The notification payload carries only the analysis id and seq;
 * subscribers always re-read the row from the table.
 */
export async function reportStage(executor: StageExecutor, input: ReportStageInput): Promise<void> {
  // Serialise `MAX(seq) + 1` per analysis: a worker stage and a cancel write in
  // different transactions and would otherwise pick the same next `seq`.
  await executor.execute(sql`
    SELECT 1 FROM analyses WHERE id = ${input.analysisId} FOR UPDATE
  `);

  const inserted = await executor.execute(sql`
    INSERT INTO analysis_events (analysis_id, seq, stage, progress, message)
    VALUES (
      ${input.analysisId},
      (SELECT COALESCE(MAX(seq), 0) + 1 FROM analysis_events WHERE analysis_id = ${input.analysisId}),
      ${input.stage},
      ${input.progress},
      ${input.message ?? null}
    )
    RETURNING seq
  `);

  const seq = readReturnedSeq(inserted);
  await executor.execute(sql`
    SELECT pg_notify(
      ${ANALYSIS_EVENTS_CHANNEL},
      json_build_object('analysisId', ${input.analysisId}::text, 'seq', ${seq}::int)::text
    )
  `);
}
