/** The made-up history of `mock/gitg`, which is counted like a real one. */

import { MOCK_COMMITS } from '@server/modules/repositories/github-client';
import { createHistoryCounter, type GitCommit } from './count';
import { type GitHistory, HISTORY_DAYS } from './git';

const ADA = { name: 'Ada Example', email: 'ada@example.com' };
/** The same person, from another address. */
const ADA_AT_WORK = { name: 'Ada Example', email: 'ada@work.example.com' };
const LIN = { name: 'Lin <b>Sample</b>', email: 'lin@example.com' };
const BOT = { name: 'tidy[bot]', email: 'tidy@example.com' };

const DAY = 24 * 60 * 60;
/** When `main` was made. */
const MAIN_AT = Date.parse('2024-05-01T00:00:00Z') / 1000;

type MockCommit = Pick<GitCommit, 'title' | 'files'> & {
  readonly by: typeof ADA;
  /** Days before the newest commit of `main`; `develop` is ahead of it. */
  readonly before: number;
};

const COMMITS: readonly MockCommit[] = [
  {
    before: -31,
    by: LIN,
    title: 'Try an experimental API module',
    files: ['services/api/experimental.py', 'docs/develop.md'],
  },
  {
    before: 0,
    by: ADA,
    title: 'Start the multi-language fixture',
    files: ['src/App.tsx', 'src/lib/api.test.ts', 'src/engine.rs'],
  },
  {
    before: 1,
    by: LIN,
    title: 'Use <b>one</b> request & [no more](https://example.com)',
    files: ['src/App.tsx', 'src/lib/api.ts'],
  },
  { before: 3, by: ADA_AT_WORK, title: 'Name the button', files: ['src/App.tsx'] },
  {
    before: 5,
    by: ADA,
    title: 'Read the address once',
    files: ['src/App.tsx', 'src/lib/api.ts', 'services/api/main.py'],
  },
  { before: 9, by: BOT, title: 'Bump react', files: ['package.json', 'src/App.tsx'] },
  {
    before: 14,
    by: LIN,
    title: 'Show an error when nothing loads',
    files: ['src/App.tsx', 'src/lib/api.ts'],
  },
  {
    before: 30,
    by: ADA,
    title: 'Try a smaller fixture first',
    files: ['README.md', 'src/App.tsx'],
  },
];

const MADE_UP: readonly GitCommit[] = COMMITS.map(({ before, by, title, files }, place) => ({
  // Only the commits that can be opened have a SHA that is known elsewhere.
  sha:
    MOCK_COMMITS.find((commit) => commit.title === title)?.sha ??
    new Bun.CryptoHasher('sha1').update(`mock/gitg commit ${place}`).digest('hex'),
  at: MAIN_AT - before * DAY,
  ...by,
  title,
  files,
}));

export function readMockHistory(head: string): GitHistory {
  const from = MADE_UP.findIndex(({ sha }) => sha === head);
  const until = MADE_UP[from]?.at ?? MAIN_AT;
  const since = until - HISTORY_DAYS * DAY;
  const counter = createHistoryCounter(() => true);
  for (const commit of MADE_UP.slice(Math.max(0, from))) {
    if (commit.at >= since) counter.add(commit);
  }
  return {
    ...counter.finish(),
    since: new Date(since * 1000).toISOString(),
    until: new Date(until * 1000).toISOString(),
    isComplete: true,
  };
}
