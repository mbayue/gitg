import type { ReactNode } from 'react';
import { Card, Screen } from '@/app/screen';
import { Button } from '@/components/ui/button';
import { MotionEntrance, MotionReveal } from '@/modules/motion';
import { DEFAULT_SKY_LIFT, useSkyLift } from '@/modules/sky';
import { RecentSlot } from './recent-slot';
import { useEntryForm } from './use-entry-form';

/**
 * The entry screen: the working tool itself, not a landing page. One repository
 * field with inline validation, the optional branch and token disclosure,
 * example repositories, and the recent-analyses slot below the form.
 *
 * Analyze is enabled only for a valid input and stays disabled while a request
 * is pending; a second press is ignored by the submit guard. Nothing is sent
 * until the person presses Analyze, and a prefilled link only fills the fields.
 */

const EXAMPLES = ['honojs/hono', 'colinhacks/zod', 'elysiajs/elysia'] as const;

export function EntryScreen(): ReactNode {
  const form = useEntryForm();
  // The entry screen rests the sun or moon at the design reference's middle height.
  useSkyLift(DEFAULT_SKY_LIFT);

  return (
    <Screen heading="Analyze a repository" align="top">
      <MotionEntrance stagger={0.07}>
        <div className="hero-sky-mist mx-auto mb-7 max-w-[40rem] px-0 py-2 sm:px-3">
          <h1 className="mb-3 text-[clamp(2.25rem,5vw,3.5rem)] leading-[1.05] font-semibold tracking-[-0.04em] text-[var(--fg)]">
            Graph any repository
          </h1>
          <p className="mx-auto mb-0 max-w-[46ch] text-balance text-[var(--fg-muted)]">
            Paste a GitHub link to see how its packages and files fit together.
          </p>
        </div>

        <MotionReveal>
          <form onSubmit={form.onSubmit} noValidate>
            <Card padded={false}>
              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="repository">
                  Repository
                </label>
                <input
                  id="repository"
                  name="repository"
                  ref={form.repositoryRef}
                  value={form.value}
                  onChange={(event) => form.setValue(event.target.value)}
                  placeholder="owner/repo or github.com/owner/repo…"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-invalid={form.isInvalid}
                  aria-describedby="repository-error"
                  className="h-[52px] min-w-0 flex-1 rounded-[var(--radius-sm)] bg-transparent px-3.5 text-[1.0625rem] text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
                />
                <Button
                  type="submit"
                  size="lg"
                  disabled={!form.canSubmit}
                  className="h-12 w-full flex-none px-5 font-semibold transition-[background-color,opacity,transform] duration-[140ms] ease-[var(--ease)] disabled:bg-[var(--disabled)] disabled:text-[var(--card-muted)] disabled:opacity-100 sm:w-auto"
                >
                  {form.pending ? 'Checking…' : 'Analyze'}
                </Button>
              </div>

              <p
                id="repository-error"
                role={form.isRateLimited ? 'status' : 'alert'}
                aria-live={form.isRateLimited ? 'polite' : undefined}
                className="min-h-6 px-3.5 pt-1 text-left text-[var(--danger)] text-sm"
              >
                {form.message}
              </p>

              <details
                open={form.optionsOpen}
                onToggle={(event) => form.setOptionsOpen(event.currentTarget.open)}
                className="group"
              >
                <summary className="flex min-h-11 cursor-pointer list-none items-center px-3.5 text-[var(--card-muted)] text-sm transition-colors duration-[140ms] ease-[var(--ease)] hover:text-[var(--card-ink)]">
                  Branch or private access
                </summary>
                <div className="grid gap-2 px-1 pt-0 pb-2 sm:grid-cols-2">
                  <label className="sr-only" htmlFor="revision">
                    Branch, tag or commit
                  </label>
                  <input
                    id="revision"
                    name="revision"
                    value={form.revision}
                    onChange={(event) => form.setRevision(event.target.value)}
                    disabled={form.pending}
                    placeholder="Branch, tag or commit (optional)…"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-11 rounded-[var(--radius-sm)] bg-[var(--field)] px-3.5 text-body text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
                  />
                  <label className="sr-only" htmlFor="token">
                    GitHub token
                  </label>
                  <input
                    id="token"
                    name="token"
                    ref={form.tokenRef}
                    type="password"
                    onChange={(event) => form.setToken(event.target.value)}
                    disabled={form.pending}
                    placeholder="GitHub token, private repos only…"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={form.needsToken}
                    aria-describedby="token-note"
                    className="h-11 rounded-[var(--radius-sm)] bg-[var(--field)] px-3.5 text-body text-[var(--card-ink)] placeholder:text-[var(--card-muted)]"
                  />
                </div>
                <p id="token-note" className="px-3.5 pb-2.5 text-[var(--card-muted)] text-sm">
                  The token stays in this tab's memory and is sent only as a request header.
                  Refreshing clears it.{form.hasToken ? ' A token is set.' : ''}
                </p>
              </details>
            </Card>
          </form>
        </MotionReveal>

        <MotionReveal>
          <fieldset
            className="mt-4 flex flex-wrap justify-center gap-2 border-0 p-0"
            aria-label="Example repositories"
          >
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                translate="no"
                onClick={() => form.fillExample(example)}
                className="min-h-11 sm:h-10 sm:min-h-0 rounded-full border border-[var(--pill-line)] bg-[var(--pill)] px-4 text-[var(--fg)] text-sm transition-colors duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)]"
              >
                {example}
              </button>
            ))}
          </fieldset>
        </MotionReveal>

        <MotionReveal>
          <p className="mx-auto mt-4 w-fit rounded-[var(--radius-sm)] bg-[var(--chrome)] px-3 py-2 text-sm text-[var(--fg)]">
            On a GitHub repo? Replace <strong translate="no">github.com</strong> with{' '}
            <strong translate="no">gitg.xyz</strong> in the address bar.
          </p>
        </MotionReveal>
        <MotionReveal>
          <RecentSlot />
        </MotionReveal>
      </MotionEntrance>
    </Screen>
  );
}
