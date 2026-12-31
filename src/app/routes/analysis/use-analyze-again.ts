import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { startFailure, useStartAnalysis } from '@/modules/analysis';

/** Starts a stopped `Analysis` again, through the same public action as the entry screen. */
export function useAnalyzeAgain(view: AnalysisView): {
  readonly pending: boolean;
  /** Why it could not start. */
  readonly message: string | null;
  readonly analyzeAgain: () => Promise<void>;
} {
  const navigate = useNavigate();
  const startAnalysis = useStartAnalysis();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function analyzeAgain(): Promise<void> {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const outcome = await startAnalysis({
        owner: view.repository.owner,
        repo: view.repository.repo,
        ref: view.ref,
      });
      await navigate({
        to: '/analyses/$analysisId',
        params: { analysisId: outcome.analysisId },
        state: { afterAnalysis: 'commit' },
      });
    } catch (error) {
      setMessage(startFailure(error).message);
    } finally {
      setPending(false);
    }
  }

  return { pending, message, analyzeAgain };
}
