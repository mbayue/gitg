import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { Card, Screen } from '@/app/screen';
import { Button } from '@/components/ui/button';
import { failureExplanation } from '@/modules/analysis';
import { MotionEntrance, MotionReveal } from '@/modules/motion';
import { DEFAULT_SKY_LIFT, useSkyLift } from '@/modules/sky';
import { useAnalyzeAgain } from './use-analyze-again';

/**
 * A stopped analysis. Failed and cancelled are different outcomes and say so:
 * a cancelled run is never described as failed or complete. Both offer the two
 * sensible next steps, and "Analyze again" starts a fresh analysis through the
 * same public action as the entry screen.
 */
export function StoppedView({
  view,
  kind,
}: {
  readonly view: AnalysisView;
  readonly kind: 'failed' | 'cancelled';
}): ReactNode {
  const { pending, message, analyzeAgain } = useAnalyzeAgain(view);
  useSkyLift(DEFAULT_SKY_LIFT);

  return (
    <Screen width="mid" heading="Analysis stopped">
      <MotionEntrance stagger={0.06}>
        <MotionReveal>
          <Card>
            <h1 className="mb-2 text-balance text-display font-semibold">
              {kind === 'failed' ? 'Analysis failed' : 'Analysis cancelled'}
            </h1>
            <p className="text-[var(--card-muted)]">{failureExplanation(kind, view.errorCode)}</p>

            <p
              role="alert"
              aria-live="polite"
              className="mt-3 min-h-6 text-[var(--danger)] text-sm empty:min-h-0"
            >
              {message}
            </p>

            <div className="mt-5 flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void analyzeAgain()}
                disabled={pending}
                className="h-11 px-5 font-semibold transition-[background-color,opacity,transform] duration-[140ms] ease-[var(--ease)]"
              >
                {pending ? 'Starting…' : 'Analyze again'}
              </Button>
              <Link
                to="/"
                className="inline-flex h-11 items-center rounded-[var(--radius-sm)] border border-[var(--card-line)] px-5 font-semibold text-[var(--card-ink)] transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--field)]"
              >
                Change repository
              </Link>
            </div>

            <p className="mt-4 text-[var(--card-muted)] text-sm">
              The result for this run was not saved, so nothing is lost by starting again.
            </p>
          </Card>
        </MotionReveal>
      </MotionEntrance>
    </Screen>
  );
}
