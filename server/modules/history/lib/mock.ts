/** The made-up history of `mock/gitg`, which is counted like a real one. */

import { createHistoryCounter, type GitCommit } from './count';
import { type GitHistory, HISTORY_DAYS } from './git';

const ADA = { name: 'Ada Example', email: 'ada@example.com' };
/** The same person, from another address. */
const ADA_AT_WORK = { name: 'Ada Example', email: 'ada@work.example.com' };
const LIN = { name: 'Lin <b>Sample</b>', email: 'lin@example.com' };
const BOT = { name: 'tidy[bot]', email: 'tidy@example.com' };

const DAY = 24 * 60 * 60;
const UNTIL = Date.parse('2024-05-01T00:00:00Z') / 1000;

type MockCommit = Pick<GitCommit, 'title' | 'files'> & {
  readonly by: typeof ADA;
  /** Days before the newest commit. */
  readonly before: number;
};

const COMMITS: readonly MockCommit[] = [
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
  { before: 40, by: ADA, title: 'Describe the fixture', files: ['README.md', 'src/App.tsx'] },
];

/** A SHA of the right shape. There is no such commit on GitHub. */
const shaOf = (head: string, place: number): string =>
  place === 0
    ? head
    : new Bun.CryptoHasher('sha1').update(`mock/gitg commit ${place}`).digest('hex');

export function readMockHistory(head: string): GitHistory {
  const counter = createHistoryCounter(() => true);
  COMMITS.forEach(({ before, by, title, files }, place) => {
    counter.add({ sha: shaOf(head, place), at: UNTIL - before * DAY, ...by, title, files });
  });
  return {
    ...counter.finish(),
    since: new Date((UNTIL - HISTORY_DAYS * DAY) * 1000).toISOString(),
    until: new Date(UNTIL * 1000).toISOString(),
    isComplete: true,
  };
}
