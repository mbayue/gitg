import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@server/lib/logger';
import { createHistoryService, type HistoryServiceOptions } from '@server/modules/history';
import type { RepositoryResolution } from '@server/modules/repositories';
import { captureLogs } from '@server/test-helpers';

const DAY = 24 * 60 * 60;
const NEWEST = Date.parse('2026-06-30T12:00:00Z') / 1000;

interface Made {
  readonly mark: number;
  /** Days before the newest commit. */
  readonly before: number;
  readonly by?: string;
  readonly title?: string;
  readonly from?: readonly number[];
  readonly write?: readonly string[];
  readonly remove?: readonly string[];
  /** From one path to another. */
  readonly move?: readonly [string, string];
}

const ADA = 'Ada <ada@example.com>';

/** Two commits before the counted days, then a branch, a merge, a move and a removed file. */
const HISTORY: readonly Made[] = [
  { mark: 1, before: 200, write: ['a.ts', 'b.ts', 'old.ts', 'gone.ts', 'quiet.ts'] },
  { mark: 2, before: 91, from: [1], write: ['a.ts', 'b.ts'] },
  { mark: 3, before: 80, from: [2], write: ['a.ts', 'dist/made.js', 'gone.ts'] },
  { mark: 4, before: 60, from: [3], by: 'ada <ADA@work.example.com>', write: ['a.ts'] },
  {
    mark: 5,
    before: 50,
    from: [3],
    by: 'Lin <lin@example.com>',
    write: ['b.ts', 'ü "x".ts', 'old.ts'],
  },
  {
    mark: 6,
    before: 40,
    from: [4, 5],
    title: 'Merge a branch',
    write: ['b.ts', 'ü "x".ts', 'old.ts'],
  },
  { mark: 7, before: 20, from: [6], move: ['old.ts', 'new.ts'], remove: ['gone.ts'] },
  {
    mark: 8,
    before: 0,
    from: [7],
    by: 'mail@example.com <12+lin@users.noreply.github.com>',
    title: 'Say \u001b[31mred\u202e <b>',
    write: ['a.ts'],
  },
];

let folder = '';
let shas: string[] = [];

function git(args: readonly string[], input = ''): string {
  const { stdout, stderr, exitCode } = Bun.spawnSync(['git', '-C', folder, ...args], {
    stdin: Buffer.from(input),
  });
  if (exitCode !== 0) throw new Error(stderr.toString());
  return stdout.toString();
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'gitg-made-'));
  git(['init', '--quiet', '--bare']);
  git(['config', 'uploadpack.allowFilter', 'true']);
  git(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const size = (text: string): number => Buffer.byteLength(text);
  const script = HISTORY.map(
    ({
      mark,
      before,
      by = ADA,
      title = `Commit ${mark}`,
      from = [],
      write = [],
      remove = [],
      move,
    }) => {
      const person = `${by} ${NEWEST - before * DAY} +0000`;
      return [
        'commit refs/heads/main',
        `mark :${mark}`,
        `author ${person}`,
        `committer ${person}`,
        `data ${size(title)}`,
        title,
        ...from.map((parent, index) => `${index === 0 ? 'from' : 'merge'} :${parent}`),
        ...write.flatMap((path) => [
          `M 100644 inline ${JSON.stringify(path)}`,
          `data ${size(`${mark} ${path}`)}`,
          `${mark} ${path}`,
        ]),
        ...remove.map((path) => `D ${path}`),
        ...(move === undefined ? [] : [`R ${move[0]} ${move[1]}`]),
        '',
      ].join('\n');
    },
  ).join('\n');
  git(['fast-import', '--quiet', `--export-marks=${join(folder, 'marks')}`], script);
  const marks = await Bun.file(join(folder, 'marks')).text();
  shas = [];
  for (const line of marks.trim().split('\n')) {
    const [mark = '', sha = ''] = line.split(' ');
    shas[Number(mark.slice(1))] = sha;
  }
});

afterAll(() => rm(folder, { recursive: true, force: true }));

function createService(
  options: Partial<HistoryServiceOptions> & { readonly isPrivate?: boolean } = {},
) {
  const { isPrivate = false, ...rest } = options;
  const logs = captureLogs();
  const downloads: string[] = [];
  const service = createHistoryService({
    repositoryService: {
      resolveRepository: async () =>
        ({ repository: { private: isPrivate } }) as unknown as RepositoryResolution,
    },
    hmacSecret: 'a-secret-of-at-least-32-characters',
    logger: createLogger({ level: 'debug', destination: logs.destination }),
    remoteOf: (owner, repo) => {
      downloads.push(`${owner}/${repo}`);
      return pathToFileURL(folder).href;
    },
    ...rest,
  });
  return { service, logs, downloads };
}

const ask = (mark: number, token?: string) => ({
  owner: 'octo',
  repo: 'hello',
  head: shas[mark] ?? '',
  ...(token !== undefined && { token }),
});

const countsOf = (files: readonly { path: string; commits: number; people: number }[]) =>
  Object.fromEntries(files.map(({ path, commits, people }) => [path, [commits, people]]));

describe('getHistory', () => {
  it('counts what git log counts, for the files that gitg shows', async () => {
    const { service } = createService();
    const history = await service.getHistory(ask(8));
    expect(history).toMatchObject({
      private: false,
      head: shas[8],
      since: '2026-04-01T12:00:00.000Z',
      until: '2026-06-30T12:00:00.000Z',
      isComplete: true,
      // The merge and the two older commits are not among them.
      commits: 5,
    });
    // `quiet.ts` did not change, `gone.ts` and `old.ts` are gone, and nobody reads `dist`.
    expect(countsOf(history.files)).toEqual({
      'a.ts': [3, 2],
      'b.ts': [1, 1],
      'new.ts': [1, 1],
      'ü "x".ts': [1, 1],
    });
    for (const { path, commits } of history.files) {
      const log = git([
        'log',
        '--full-history',
        '--no-merges',
        '--format=%H',
        `--since=${NEWEST - 90 * DAY}`,
        shas[8] ?? '',
        '--',
        path,
      ]);
      expect(log.trim().split('\n')).toHaveLength(commits);
    }
  });

  it('counts one person once, and never gives an email address away', async () => {
    const { service, logs } = createService();
    const history = await service.getHistory(ask(8));
    // Ada has two addresses; whoever made the last commit has an address instead of a name.
    expect(history.people).toBe(3);
    expect(JSON.stringify(history)).not.toContain('example.com');
    expect(JSON.stringify(history)).not.toContain('noreply');
    expect(JSON.stringify(logs.entries())).not.toContain('example.com');
  });

  it('names the newest commits of a file first, as plain text', async () => {
    const { service } = createService();
    const { files, latest } = await service.getHistory(ask(8));
    const file = files.find(({ path }) => path === 'a.ts');
    expect(file?.latest.map((place) => latest[place])).toEqual([
      {
        sha: shas[8] ?? '',
        title: 'Say [31mred <b>',
        author: 'mail',
        committedAt: '2026-06-30T12:00:00.000Z',
      },
      {
        sha: shas[4] ?? '',
        title: 'Commit 4',
        author: 'ada',
        committedAt: '2026-05-01T12:00:00.000Z',
      },
      {
        sha: shas[3] ?? '',
        title: 'Commit 3',
        author: 'Ada',
        committedAt: '2026-04-11T12:00:00.000Z',
      },
    ]);
  });

  it('counts the first commit of a repository, and a commit that has gone by', async () => {
    const { service } = createService();
    const first = await service.getHistory(ask(1));
    expect(first).toMatchObject({ commits: 1, isComplete: true });
    expect(first.files).toHaveLength(5);
    const second = await service.getHistory(ask(2));
    // The older commit is out of sight, and the files it added are not counted here.
    expect(second).toMatchObject({ commits: 1, isComplete: true });
    expect(countsOf(second.files)).toEqual({ 'a.ts': [1, 1], 'b.ts': [1, 1] });
  });

  it('counts a moved file from its new path, and not what happened at the old one', async () => {
    const { service } = createService();
    const before = countsOf((await service.getHistory(ask(6))).files);
    expect(before['old.ts']).toEqual([1, 1]);
    expect(before['new.ts']).toBeUndefined();
    const after = countsOf((await service.getHistory(ask(7))).files);
    expect(after['old.ts']).toBeUndefined();
    expect(after['new.ts']).toEqual([1, 1]);
  });

  it('says so when it could not count everything', async () => {
    const { service } = createService({ limits: { maxChanges: 8 } });
    const history = await service.getHistory(ask(8));
    expect(history.isComplete).toBe(false);
    expect(history.commits).toBeGreaterThan(0);
    expect(history.commits).toBeLessThan(5);
    // Also when the files of the open commit are too many, and the commits are not.
    const few = createService({ limits: { maxChanges: 4 } });
    expect(await few.service.getHistory(ask(1))).toMatchObject({ isComplete: false });
  });

  it('answers 504 when nothing can be read in time, and leaves nothing behind', async () => {
    const { service } = createService({ limits: { downloadMs: 0, cutDownloadMs: 0 } });
    await expect(service.getHistory(ask(8))).rejects.toMatchObject({
      status: 504,
      type: 'https://gitg.xyz/problems/history-too-large',
    });
    const left = await readdir(tmpdir());
    expect(left.filter((name) => name.startsWith('gitg-history-'))).toEqual([]);
  });

  it('downloads once for everybody who asks at the same time, and again when it is old', async () => {
    let time = 0;
    const { service, downloads } = createService({ now: () => time });
    const [one, two] = await Promise.all([
      service.getHistory(ask(8)),
      service.getHistory({ ...ask(8), owner: 'OCTO', head: (shas[8] ?? '').toUpperCase() }),
    ]);
    expect(two).toEqual(one);
    await service.getHistory(ask(8));
    expect(downloads).toHaveLength(1);
    time += 16 * 60 * 1000;
    await service.getHistory(ask(8));
    expect(downloads).toHaveLength(2);
  });

  it('asks to wait when too many are being read', async () => {
    const { service } = createService();
    const answers = await Promise.allSettled([2, 3, 4, 5].map((at) => service.getHistory(ask(at))));
    expect(answers.filter(({ status }) => status === 'fulfilled')).toHaveLength(3);
    expect(answers.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { status: 503, headers: { 'retry-after': '5' } },
    });
    await expect(service.getHistory(ask(5))).resolves.toMatchObject({ isComplete: true });
  });

  it('keeps a private history to its token, and names nothing in the log', async () => {
    const { service, logs, downloads } = createService({ isPrivate: true });
    await service.getHistory(ask(8, 'token-one'));
    await service.getHistory(ask(8, 'token-one'));
    await service.getHistory(ask(8, 'token-two'));
    expect(downloads).toHaveLength(2);
    const lines = JSON.stringify(logs.entries());
    expect(logs.entries()).toHaveLength(2);
    expect(lines).not.toMatch(/token-one|token-two|octo|hello/);
  });

  it('sends a token only for a private repository', async () => {
    const seen: (string | null)[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        seen.push(request.headers.get('authorization'));
        return new Response('no', { status: 404 });
      },
    });
    try {
      for (const isPrivate of [false, true]) {
        const { service, logs } = createService({
          isPrivate,
          remoteOf: () => `http://127.0.0.1:${server.port}/octo/hello.git`,
        });
        await expect(service.getHistory(ask(8, 'my-token'))).rejects.toMatchObject({
          status: 502,
          detail: 'The history could not be downloaded from GitHub.',
        });
        const lines = JSON.stringify(logs.entries());
        expect(lines).toContain('could not be read');
        expect(lines).not.toMatch(/my-token|Basic/);
        if (isPrivate) expect(lines).not.toMatch(/octo|hello/);
      }
    } finally {
      await server.stop(true);
    }
    expect(seen).toEqual([null, `Basic ${btoa('x-access-token:my-token')}`]);
  });
});
