import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import type { AnalysisView, SuccessEnvelope } from '@/api/contracts';
import { analysisQueryKey, progressUpdate } from '@/modules/analysis';
import { getAnalysis } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { openProgressSession, type ReconnectPlan, settleProgress } from '@/modules/progress-stream';

/**
 * Keeps one running analysis live: each streamed stage is patched into the
 * query cache, then the session settles against the stored analysis, because
 * 100 percent also happens for failed and cancelled runs.
 *
 * The hook also owns the visible recovery state. A dropped connection is
 * announced while the session backs off; when it gives up, `gaveUp` stops the
 * screen claiming to be live and `retry` reads the analysis again. The stream
 * reopens on a credential change, so a stream opened with an old token never
 * updates the new query key.
 */
export interface AnalysisProgress {
  /** The announced reconnect, or `null` while connected. */
  readonly reconnect: ReconnectPlan | null;
  /** The session ran out of retries; the screen must stop claiming it is live. */
  readonly gaveUp: boolean;
  /** Reads the analysis again and reopens the stream. */
  readonly retry: () => void;
}

export function useAnalysisProgress(analysisId: string): AnalysisProgress {
  const queryClient = useQueryClient();
  const epoch = useCredentialStore((state) => state.epoch);
  const [reconnect, setReconnect] = useState<ReconnectPlan | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryCount is the deliberate signal that reopens the session after a manual retry.
  useEffect(() => {
    const controller = new AbortController();
    const key = analysisQueryKey(analysisId, epoch);
    setReconnect(null);
    setGaveUp(false);

    const patch = (fields: Partial<AnalysisView>): void => {
      queryClient.setQueryData<SuccessEnvelope<AnalysisView>>(key, (current) =>
        current === undefined ? current : { ...current, data: { ...current.data, ...fields } },
      );
    };

    const readStored = async (): Promise<{ status: AnalysisView['status'] }> =>
      (await getAnalysis(analysisId, { token: currentToken(), signal: controller.signal })).data;

    const run = async (): Promise<void> => {
      const session = openProgressSession({
        analysisId,
        token: currentToken(),
        signal: controller.signal,
        onReconnect: (plan) => {
          if (!controller.signal.aborted) setReconnect(plan);
        },
        onReconnected: () => {
          if (!controller.signal.aborted) setReconnect(null);
        },
      });

      const conclusion = await settleProgress({
        events: (async function* tracked() {
          for await (const event of session) {
            const update = progressUpdate(event);
            if (update !== null) patch(update);
            yield event;
          }
        })(),
        readStored,
      });
      // A new credential or a manual retry already replaced this run; its
      // conclusion must not touch the current view.
      if (controller.signal.aborted) return;

      if (conclusion.kind === 'terminal') {
        setReconnect(null);
        // Replace the whole record first, so the summary never renders from a
        // progress-shaped record with only its status patched.
        const settled = await queryClient
          .fetchQuery({
            queryKey: key,
            queryFn: () => getAnalysis(analysisId, { token: currentToken() }),
            staleTime: 0,
            retry: false,
          })
          .then(
            () => true,
            () => false,
          );
        // Without the full record the progress view stays (a progress-shaped
        // record must never render as an empty summary); offer a manual retry.
        if (!settled && !controller.signal.aborted) setGaveUp(true);
        return;
      }

      if (conclusion.kind === 'stopped') {
        setReconnect(null);
        patch({ status: conclusion.status });
        return;
      }

      if (conclusion.kind === 'unreadable') {
        // Re-read via the query cache: an authoritative 404 (or settled status)
        // unmounts ProgressView and aborts this effect; a transient failure
        // leaves ProgressView mounted, so it must stop claiming to be live.
        setReconnect(null);
        await queryClient.invalidateQueries({ queryKey: key });
        if (!controller.signal.aborted) setGaveUp(true);
        return;
      }

      // The stored analysis is still running, but this session cannot follow
      // it: either the retries ran out, the server refused the stream, or a
      // terminal event raced ahead of the stored row. Stop claiming the screen
      // is live and leave a manual retry.
      const outcome = await session.settled;
      if (!controller.signal.aborted && outcome !== 'aborted') {
        setReconnect(null);
        setGaveUp(true);
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [analysisId, epoch, queryClient, retryCount]);

  const retry = useCallback(() => {
    const key = analysisQueryKey(analysisId, epoch);
    setGaveUp(false);
    setReconnect(null);
    void queryClient.invalidateQueries({ queryKey: key });
    setRetryCount((count) => count + 1);
  }, [analysisId, epoch, queryClient]);

  return { reconnect, gaveUp, retry };
}
