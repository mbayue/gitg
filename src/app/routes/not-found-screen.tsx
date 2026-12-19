import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Card, Screen } from '@/app/screen';
import { useDocumentSeo } from '@/app/use-document-seo';
import { MotionEntrance, MotionReveal } from '@/modules/motion';
import { DEFAULT_SKY_LIFT, useSkyLift } from '@/modules/sky';

/** Any address the app does not own renders the entry screen's shape, not a 404 page. */
export function NotFoundScreen(): ReactNode {
  useDocumentSeo({
    title: 'Page not found — gitg',
    robots: 'noindex, nofollow',
    canonicalPath: '/',
  });
  useSkyLift(DEFAULT_SKY_LIFT);
  return (
    <Screen width="mid" heading="Page not found">
      <MotionEntrance stagger={0.06}>
        <MotionReveal>
          <Card>
            <p className="mb-1 font-mono text-sm font-medium text-[var(--card-muted)]">404</p>
            <h1 className="mb-2 text-balance text-display font-semibold">Page not found</h1>
            <p className="mb-5 text-[var(--card-muted)]">
              That address does not match anything in <span translate="no">gitg</span>. Start with a
              repository instead.
            </p>
            <Link
              to="/"
              className="inline-flex h-12 items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-5 font-semibold text-[var(--accent-ink)] transition-opacity duration-[140ms] ease-[var(--ease)] hover:opacity-90"
            >
              Graph a repository
            </Link>
          </Card>
        </MotionReveal>
      </MotionEntrance>
    </Screen>
  );
}
