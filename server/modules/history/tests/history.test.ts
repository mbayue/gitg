import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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
  /** The date in seconds, in place of those days. */
  readonly at?: number;
  readonly by?: string;
  readonly title?: string;
  readonly from?: readonly number[];
  readonly write?: readonly string[];
  /** Symbolic links and submodules, which have no contents that gitg shows. */
  readonly link?: readonly string[];
  readonly submodule?: readonly string[];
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
let shas: readonly string[] = [];
const made: string[] = [];

/** A folder that is deleted after the tests. */
async function newFolder(name: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), `gitg-${name}-`));
  made.push(path);
  return path;
}

function git(args: readonly string[], input = '', at = folder): string {
  const { stdout, stderr, exitCode } = Bun.spawnSync(['git', '-C', at, ...args], {
    stdin: Buffer.from(input),
    env: { ...process.env },
  });
  if (exitCode !== 0) throw new Error(stderr.toString());
  return stdout.toString();
}

/** A `Repository` with these commits, and the SHA of each one at the place of its mark. */
async function makeRepository(
  commits: readonly Made[],
): Promise<{ folder: string; shas: readonly string[] }> {
  const at = await newFolder('made');
  git(['init', '--quiet', '--bare'], '', at);
  git(['config', 'uploadpack.allowFilter', 'true'], '', at);
  git(['config', 'uploadpack.allowAnySHA1InWant', 'true'], '', at);
  const size = (text: string): number => Buffer.byteLength(text);
  const script = commits
    .map(
      ({
        mark,
        before,
        at: second = Math.round(NEWEST - before * DAY),
        by = ADA,
        title = `Commit ${mark}`,
        from = [],
        write = [],
        link = [],
        submodule = [],
        remove = [],
        move,
      }) => {
        const person = `${by} ${second} +0000`;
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
          ...link.flatMap((path) => [
            `M 120000 inline ${JSON.stringify(path)}`,
            `data ${size(`${mark}`)}`,
            `${mark}`,
          ]),
          ...submodule.map((path) => `M 160000 ${String(mark).repeat(40).slice(0, 40)} ${path}`),
          ...remove.map((path) => `D ${path}`),
          ...(move === undefined ? [] : [`R ${move[0]} ${move[1]}`]),
          '',
        ].join('\n');
      },
    )
    .join('\n');
  git(['fast-import', '--quiet', `--export-marks=${join(at, 'marks')}`], script, at);
  const marks = await Bun.file(join(at, 'marks')).text();
  const found: string[] = [];
  for (const line of marks.trim().split('\n')) {
    const [mark = '', sha = ''] = line.split(' ');
    found[Number(mark.slice(1))] = sha;
  }
  return { folder: at, shas: found };
}

/** What the service has not deleted, or another server on this machine is using. */
const historyFolders = async (): Promise<readonly string[]> =>
  (await readdir(tmpdir())).filter((name) => name.startsWith('gitg-history-')).sort();

/** Commits that follow each other, the oldest first. */
const inARow = (commits: readonly Omit<Made, 'mark' | 'from'>[]): readonly Made[] =>
  commits.map((commit, index) => ({
    ...commit,
    mark: index + 1,
    ...(index > 0 && { from: [index] }),
  }));

/** Runs with other variables in the environment of this process. */
async function withEnvironment<T>(
  variables: Readonly<Record<string, string>>,
  run: () => Promise<T>,
): Promise<T> {
  const before = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
  try {
    return await run();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function writeProgram(path: string, lines: readonly string[]): Promise<void> {
  await writeFile(path, ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 });
}

/** Puts these lines of a shell script in front of every call of Git. */
async function withGit<T>(lines: readonly string[], run: () => Promise<T>): Promise<T> {
  const bin = await newFolder('bin');
  await writeProgram(join(bin, 'git'), [...lines, `exec '${Bun.which('git')}' "$@"`]);
  return withEnvironment({ PATH: `${bin}:${process.env.PATH}` }, run);
}

beforeAll(async () => {
  ({ folder, shas } = await makeRepository(HISTORY));
});

afterAll(() => Promise.all(made.map((path) => rm(path, { recursive: true, force: true }))));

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

/** Reads a `Repository` of its own, from its newest commit. */
async function serviceOf(
  commits: readonly Made[],
  options: Partial<HistoryServiceOptions> = {},
): Promise<{
  service: ReturnType<typeof createService>['service'] & {
    readonly newest: ReturnType<typeof ask>;
  };
}> {
  const own = await makeRepository(commits);
  const { service } = createService({
    remoteOf: () => pathToFileURL(own.folder).href,
    ...options,
  });
  return { service: { ...service, newest: { ...ask(0), head: own.shas.at(-1) ?? '' } } };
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

  it('leaves email addresses out of titles, and nothing else', async () => {
    const titles = [
      'Thanks <ann.o+x@mail.example>, and (eve@example.co.uk)',
      'Bump react@19.2.0-rc.1 and @types/node@22.1.0',
      "Drop bob@example.com-only rules of o'brien@example.com",
      'Ask bob@example.xn--p1ai, bob@163.com and bob@उदाहरण.भारत',
      'Add src/logo@2x.png for hibernate@6.2.0.Final and foo@1.0.0-next.beta',
    ];
    const { service } = await serviceOf(
      inARow(titles.map((title, at) => ({ before: 6 - at, title, write: ['a.ts'] }))),
    );
    const { latest } = await service.getHistory(service.newest);
    // A file names its five newest.
    expect(latest.map(({ title }) => title)).toEqual([
      'Add src/logo@2x.png for hibernate@6.2.0.Final and foo@1.0.0-next.beta',
      'Ask [email], [email] and [email]',
      'Drop [email]-only rules of [email]',
      'Bump react@19.2.0-rc.1 and @types/node@22.1.0',
      'Thanks <[email]>, and ([email])',
    ]);
  });

  it('is not held up by titles that only look like addresses', async () => {
    const title = `${'x'.repeat(400)}@${'a.'.repeat(190)}1`;
    const { service } = await serviceOf(
      inARow(
        Array.from({ length: 2_000 }, (_, at) => ({
          before: 1 - at / 2_000,
          title,
          write: [`${at % 500}.ts`],
        })),
      ),
    );
    const start = performance.now();
    expect(await service.getHistory(service.newest)).toMatchObject({ commits: 2_000 });
    expect(performance.now() - start).toBeLessThan(4_000);
  }, 30_000);

  it('counts no links and no submodules, which gitg does not show', async () => {
    const { service } = await serviceOf(
      inARow([
        { before: 2, write: ['a.ts'], link: ['link.ts'], submodule: ['vendor-kit'] },
        { before: 1, write: ['a.ts'], link: ['link.ts'], submodule: ['vendor-kit'] },
      ]),
    );
    const history = await service.getHistory(service.newest);
    expect(history).toMatchObject({ commits: 2, isComplete: true });
    expect(countsOf(history.files)).toEqual({ 'a.ts': [2, 1] });
  });

  it('says that nothing changed when only old commits were merged', async () => {
    const { service } = await serviceOf([
      { mark: 1, before: 200, write: ['a.ts'] },
      { mark: 2, before: 150, from: [1], write: ['b.ts'] },
      { mark: 3, before: 140, from: [1], write: ['c.ts'] },
      { mark: 4, before: 0, from: [2, 3], write: ['c.ts'] },
    ]);
    expect(await service.getHistory(service.newest)).toMatchObject({
      commits: 0,
      people: 0,
      files: [],
      isComplete: true,
    });
  });

  it('answers 504 when very long paths would make the answer endless', async () => {
    const folders = `${'d'.repeat(200)}/`.repeat(19);
    const { service } = await serviceOf([
      {
        mark: 1,
        before: 0,
        write: Array.from({ length: 2_400 }, (_, at) => `${folders}${at}.ts`),
      },
    ]);
    await expect(service.getHistory(service.newest)).rejects.toMatchObject({ status: 504 });
  }, 30_000);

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

  it('counts what was merged, also into a branch that is older than the counted days', async () => {
    const { shas: all, folder: at } = await makeRepository([
      { mark: 1, before: 200, write: ['a.ts'] },
      { mark: 2, before: 120, from: [1], write: ['a.ts'] },
      { mark: 3, before: 40, from: [1], write: ['b.ts'] },
      { mark: 4, before: 30, from: [3], write: ['b.ts'] },
      { mark: 5, before: 20, from: [4], write: ['b.ts'] },
      { mark: 6, before: 10, from: [2, 5], write: ['b.ts'] },
      { mark: 7, before: 0, from: [6], write: ['a.ts'] },
    ]);
    const { service } = createService({ remoteOf: () => pathToFileURL(at).href });
    const merged = await service.getHistory({ ...ask(0), head: all[6] ?? '' });
    expect(merged).toMatchObject({ commits: 3, isComplete: true });
    expect(countsOf(merged.files)).toEqual({ 'b.ts': [3, 1] });
    const after = await service.getHistory({ ...ask(0), head: all[7] ?? '' });
    expect(after).toMatchObject({ commits: 4, isComplete: true });
    expect(countsOf(after.files)).toEqual({ 'a.ts': [1, 1], 'b.ts': [3, 1] });
  });

  it('says so when it could not count everything', async () => {
    const { service } = createService({ limits: { maxChanges: 8 } });
    const history = await service.getHistory(ask(8));
    expect(history.isComplete).toBe(false);
    expect(history.commits).toBeGreaterThan(0);
    expect(history.commits).toBeLessThan(5);
    // Also when the files of the open commit are too many, and the commits are not.
    const few = createService({ limits: { maxPaths: 4 } });
    expect(await few.service.getHistory(ask(1))).toMatchObject({ isComplete: false });
  });

  it('stops at a limit for commits, also when they change no file', async () => {
    const { service } = await serviceOf(
      inARow([{ before: 5, write: ['a.ts'] }, { before: 4 }, { before: 3 }, { before: 2 }]),
      { limits: { maxCommits: 3 } },
    );
    expect(await service.getHistory(service.newest)).toMatchObject({
      commits: 3,
      isComplete: false,
    });
  });

  it('answers 504, and never that nothing changed, when no commit could be counted', async () => {
    for (const limits of [
      { maxChanges: 1 },
      { maxPrintedBytes: 20 },
      { maxBytes: 1 },
      { countMs: 0 },
    ]) {
      const { service } = createService({ limits });
      await expect(service.getHistory(ask(8))).rejects.toMatchObject({
        status: 504,
        type: 'https://gitg.xyz/problems/history-too-large',
      });
    }
  });

  it('counts only the newest commits, in a folder of its own, when all are too much', async () => {
    const { service } = await serviceOf(
      inARow(
        Array.from({ length: 1_050 }, (_, at) => ({ before: 1 - at / 1_050, write: ['a.ts'] })),
      ),
      { limits: { downloadMs: 3_000 } },
    );
    const modes = join(await newFolder('modes'), 'modes');
    const history = await withGit(
      [
        `stat -c %a "$PWD" >> '${modes}'`,
        'case "$*" in *" --shallow-since="*) exec sleep 60 ;; esac',
      ],
      () => service.getHistory(service.newest),
    );
    // What the oldest of the thousand changed is not known, because its parent is not there.
    expect(history).toMatchObject({ commits: 999, people: 1, isComplete: false });
    expect(countsOf(history.files)).toEqual({ 'a.ts': [999, 1] });
    expect(new Set((await Bun.file(modes).text()).trim().split('\n'))).toEqual(new Set(['700']));
  }, 30_000);

  it('counts what is there already when the rest takes too long', async () => {
    const { shas: all, folder: at } = await makeRepository([
      { mark: 1, before: 200, write: ['a.ts'] },
      { mark: 2, before: 30, from: [1], write: ['b.ts'] },
      { mark: 3, before: 20, from: [2, 1], write: ['b.ts'] },
      { mark: 4, before: 0, from: [3], write: ['a.ts'] },
    ]);
    const { service } = createService({
      remoteOf: () => pathToFileURL(at).href,
      limits: { downloadMs: 2_000 },
    });
    const history = await withGit(['case "$*" in *" --deepen="*) exec sleep 12 ;; esac'], () =>
      service.getHistory({ ...ask(0), head: all[4] ?? '' }),
    );
    expect(history).toMatchObject({ commits: 1, isComplete: false });
    expect(countsOf(history.files)).toEqual({ 'a.ts': [1, 1] });
  }, 30_000);

  it('does not wait for a helper that Git leaves behind', async () => {
    const { service } = createService({ limits: { downloadMs: 400 } });
    // It keeps the output open and does not listen when it is asked to end.
    const helper = `(trap '' TERM; exec sleep 12) &`;
    const start = performance.now();
    await withGit([`case "$*" in *" fetch "*) ${helper} exit 0 ;; esac`], async () => {
      await expect(service.getHistory(ask(8))).rejects.toMatchObject({ status: 504 });
    });
    expect(performance.now() - start).toBeLessThan(8_000);
  }, 30_000);

  it('gives Git and its helpers only so much memory', async () => {
    const limit = join(await newFolder('memory'), 'limit');
    const { service } = createService();
    await withGit([`ulimit -v >> '${limit}'`], () => service.getHistory(ask(8)));
    const limits = (await Bun.file(limit).text()).trim().split('\n');
    expect(new Set(limits)).toEqual(new Set([String(1024 * 1024)]));
  });

  it('ends Git when the server stops, and reads nothing after that', async () => {
    const begun = join(await newFolder('begun'), 'begun');
    const { service } = createService();
    const before = await historyFolders();
    await withGit(
      [`case "$*" in *" fetch "*) touch '${begun}'; exec sleep 12 ;; esac`],
      async () => {
        const start = performance.now();
        const answer = service.getHistory(ask(8)).catch((error: unknown) => error);
        while (!(await Bun.file(begun).exists())) await Bun.sleep(10);
        await service.stop();
        expect(await answer).toMatchObject({ status: 503 });
        expect(performance.now() - start).toBeLessThan(8_000);
      },
    );
    expect(await historyFolders()).toEqual(before);
    await expect(service.getHistory(ask(7))).rejects.toMatchObject({ status: 503 });
  }, 30_000);

  it('runs no hook, whatever the configuration of the machine says', async () => {
    const trap = await newFolder('trap');
    const sprung = join(trap, 'sprung');
    await mkdir(join(trap, 'hooks'));
    await writeProgram(join(trap, 'hooks', 'reference-transaction'), [`touch '${sprung}'`]);
    await Bun.write(
      join(trap, 'config'),
      `[core]\n\thooksPath = ${join(trap, 'hooks')}\n[init]\n\ttemplateDir = ${trap}\n`,
    );
    await withEnvironment({ GIT_CONFIG_GLOBAL: join(trap, 'config') }, async () => {
      // The trap works: Git on its own runs the hook.
      git(['update-ref', 'refs/heads/trap', shas[8] ?? '']);
      expect(await Bun.file(sprung).exists()).toBe(true);
      await rm(sprung);
      const { service } = createService();
      expect(await service.getHistory(ask(8))).toMatchObject({ commits: 5 });
      expect(await Bun.file(sprung).exists()).toBe(false);
    });
  });

  it('reads commits with a date that is not possible', async () => {
    const late = await serviceOf(
      inARow([
        { before: 0, write: ['a.ts'] },
        { before: 0, at: 9_000_000_000_000, write: ['a.ts'] },
      ]),
    );
    const { latest, ...history } = await late.service.getHistory(late.service.newest);
    expect(history).toMatchObject({ commits: 1, until: '9999-12-31T23:59:59.000Z' });
    expect(latest[0]?.committedAt).toBe('9999-12-31T23:59:59.000Z');
    // Ninety days before these there was no date yet.
    const early = await serviceOf(
      inARow([
        { before: 0, at: 1, write: ['a.ts'] },
        { before: 0, at: 5, write: ['a.ts'] },
      ]),
    );
    expect(await early.service.getHistory(early.service.newest)).toMatchObject({
      commits: 2,
      isComplete: true,
    });
  });

  it('counts everybody without a name and an address as one person', async () => {
    const { service } = await serviceOf(
      inARow([
        { before: 3, by: '<>', write: ['a.ts'] },
        { before: 2, by: '<>', write: ['a.ts'] },
        { before: 1, write: ['a.ts'] },
      ]),
    );
    const { people, files, latest } = await service.getHistory(service.newest);
    expect(people).toBe(2);
    expect(countsOf(files)).toEqual({ 'a.ts': [3, 2] });
    expect(latest.map(({ author }) => author)).toEqual(['Ada', 'Unknown', 'Unknown']);
  });

  it('answers 504 when nothing can be read in time, and leaves nothing behind', async () => {
    const { service } = createService({ limits: { downloadMs: 0, cutDownloadMs: 0 } });
    const before = await historyFolders();
    await expect(service.getHistory(ask(8))).rejects.toMatchObject({
      status: 504,
      type: 'https://gitg.xyz/problems/history-too-large',
    });
    expect(await historyFolders()).toEqual(before);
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

  it('names a private repository nowhere, also when nobody sent a token', async () => {
    const { service, logs } = createService({ isPrivate: true });
    await service.getHistory(ask(8));
    expect(logs.entries()).toHaveLength(1);
    expect(JSON.stringify(logs.entries())).not.toMatch(new RegExp(`octo|hello|${shas[8]}`));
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
