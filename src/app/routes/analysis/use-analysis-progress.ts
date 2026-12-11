import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { AnalysisView, SuccessEnvelope } from '@/api/contracts';
import { analysisQueryKey, progressUpdate } from '@/modules/analysis';
import { getAnalysis } from '@/modules/api';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { openProgressSession, settleProgress } from '@/modules/progress-stream';

/**
 * Keeps one running analysis live: each streamed stage is patched into the
 * query cache, then the session settles against the stored analysis, because
 * 100 percent also happens for failed and cancelled runs. The stream reopens on
 * a credential change, so a stream opened with an old token never updates the
 * new query key.
 */
export function useAnalysisProgress(analysisId: string): void {
  const queryClient = useQueryClient();
  const epoch = useCredentialStore((state) => state.epoch);

  useEffect(() => {
    const controller = new AbortController();
    const key = analysisQueryKey(analysisId, epoch);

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
      if (conclusion.kind === 'terminal') {
        patch({ status: conclusion.status });
        // Replace the whole record so the summary reads the settled result.
        await queryClient
          .fetchQuery({
            queryKey: key,
            queryFn: () => getAnalysis(analysisId, { token: currentToken() }),
            staleTime: 0,
            retry: false,
          })
          .catch(() => undefined);
        return;
      }

      if (conclusion.kind === 'stopped') {
        patch({ status: conclusion.status });
        return;
      }

      if (conclusion.kind === 'unreadable') {
        // The analysis can no longer be read: stop claiming it is running and
        // let the analysis address show its neutral unavailable view.
        await queryClient.invalidateQueries({ queryKey: key });
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [analysisId, epoch, queryClient]);
}
