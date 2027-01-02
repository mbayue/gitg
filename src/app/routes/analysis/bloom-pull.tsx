import { Link, useSearch } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { AnalysisView, PullRequest } from '@/api/contracts';
import { usePull } from '../use-pull';

/** What happened to a pull request, and where it comes from. */
function pullWords({ state, base, head }: PullRequest): ReactNode {
  const branches = (
    <>
      from <span translate="no">{head.ref}</span> into <span translate="no">{base}</span>
    </>
  );
  switch (state) {
    case 'merged':
      return <>, merged {branches}</>;
    case 'closed':
      return <>, closed without merging, {branches}</>;
    case 'draft':
      return <>, a draft {branches}</>;
    case 'open':
      return <>, open, {branches}</>;
  }
}

/** The pull request that a comparison is of: its title, as plain text, and what became of it. */
export function PullAbout({
  view,
  number,
}: {
  readonly view: AnalysisView;
  readonly number: number;
}): ReactNode {
  const { owner, repo } = view.repository;
  const { compare } = useSearch({ strict: false });
  const { data: pull } = usePull(owner, repo, number);
  const isCurrent = pull?.head.sha === view.commitSha && pull.from === compare;
  return (
    <section aria-label="Pull request">
      {pull !== undefined && pull.title !== '' && (
        <p dir="auto" className="bloom-lead font-semibold">
          {pull.title}
        </p>
      )}
      <p className="bloom-small mt-1">
        <a
          href={`https://github.com/${owner}/${repo}/pull/${number}`}
          target="_blank"
          rel="noopener noreferrer"
          className="bloom-inline"
        >
          Pull request #{number}
          <span className="sr-only"> on GitHub, in a new tab</span>
        </a>
        {pull !== undefined && pullWords(pull)}
      </p>
      {pull !== undefined && !isCurrent && (
        <p className="mt-2">
          These are not its newest changes.{' '}
          <Link
            to="/$owner/$repo/pull/$number"
            params={{ owner, repo, number: String(number) }}
            className="bloom-inline"
          >
            Open those
          </Link>
        </p>
      )}
    </section>
  );
}
