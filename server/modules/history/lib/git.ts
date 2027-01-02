/**
 * Reads the history of a `Repository` with Git itself. Git downloads commits and lists of
 * files into a folder of its own, without the contents of any file, and the folder is
 * deleted right after. Nothing is ever checked out, and no hook, filter or config of the
 * `Repository` is used, so nothing in it can run.
 */

import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ARCHIVE_ENTRIES } from '@server/modules/repositories';
import { createHistoryCounter, type GitCommit, type HistoryCounts, secondInRange } from './count';

/** How far back is counted, from the open commit. */
export const HISTORY_DAYS = 90;
/**
 * How many commits more are downloaded each time, until none of the counted days is missing.
 * Git leaves out everything before a merge when one side of it is older than these days.
 */
const DEEPER = [1, 10, 100, 1_000].map((commits) => `--deepen=${commits}`);
/**
 * How many commits back are downloaded when those days are too much at once. Where much is
 * merged, a few commits back can be thousands, so the first step has to stay small.
 */
const FIRST_CUT_DEPTH = '--depth=20';
/** What is tried after that. A step that is too much loses nothing of the one before. */
const LATER_CUT_DEPTHS = ['--depth=100', '--depth=1000'] as const;

export interface GitLimits {
  /** How long the whole download may take, and how long the shorter one after that. */
  readonly downloadMs: number;
  readonly cutDownloadMs: number;
  readonly countMs: number;
  readonly maxBytes: number;
  /** Files of the open commit. */
  readonly maxPaths: number;
  readonly maxCommits: number;
  /** Changed files of all commits together. */
  readonly maxChanges: number;
  /** How much Git may print, because a small download can hold very long names. */
  readonly maxPrintedBytes: number;
}

export const GIT_LIMITS: GitLimits = {
  downloadMs: 10_000,
  cutDownloadMs: 6_000,
  countMs: 8_000,
  maxBytes: 100 * 1024 * 1024,
  // An archive with more entries is not analyzed either.
  maxPaths: MAX_ARCHIVE_ENTRIES,
  maxCommits: 100_000,
  maxChanges: 2_000_000,
  maxPrintedBytes: 64 * 1024 * 1024,
};

/** Git knows this name on Windows too, but not the one that Windows has for it. */
const NOTHING = '/dev/null';
const MAX_LOG_TOKEN_LENGTH = 64 * 1024;
const MAX_ERROR_LENGTH = 2_000;
const LOOK_AGAIN_MS = 200;
const HARD_END_AFTER_MS = 1_000;
/** A few folders inside each other can stand for millions of files, which Git lists in memory. */
const MAX_MEMORY_KB = 1024 * 1024;
/** Sets the limit for Git and everything that it starts. */
const WITH_LESS_MEMORY =
  process.platform === 'linux'
    ? ['/bin/sh', '-c', `ulimit -v ${MAX_MEMORY_KB} && exec git "$@"`, 'git']
    : ['git'];
/** Windows, where gitg is only developed, has no groups of processes. */
const HAS_GROUPS = process.platform !== 'win32';

export interface GitHistory extends HistoryCounts {
  /** When the counted days begin and end; they end with the open commit. */
  readonly since: string;
  readonly until: string;
  /** `false` when only the newest commits of these days could be counted. */
  readonly isComplete: boolean;
}

export interface GitHistoryQuery {
  /** Where to download from. */
  readonly remote: string;
  /** The full SHA of the open commit. */
  readonly head: string;
  /** Only for a private `Repository`. */
  readonly token?: string | undefined;
  /** Picks the files that gitg shows, from all files of the open commit. */
  readonly shownFiles: (paths: readonly string[]) => ReadonlySet<string>;
  readonly limits?: Partial<GitLimits> | undefined;
  /** Ends Git at once, and the promise rejects with its reason. */
  readonly signal?: AbortSignal | undefined;
}

/** Git took longer, or got more, than is allowed. */
export class HistoryTooLargeError extends Error {
  override readonly name = 'HistoryTooLargeError';
}

/** Git is missing or failed. The message is for the log and never holds the token. */
export class GitFailedError extends Error {
  override readonly name = 'GitFailedError';
}

/** What a proxy, a custom certificate or Windows needs. Secrets of this process stay out. */
const PASSED_ON = [
  'PATH',
  'Path',
  'SystemRoot',
  'TEMP',
  'TMP',
  'HTTPS_PROXY',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
  'GIT_SSL_CAINFO',
  'SSL_CERT_FILE',
  'CURL_CA_BUNDLE',
];

function gitEnvironment(folder: string, remote: URL, token: string | undefined) {
  const config: [string, string][] = [
    ['core.hooksPath', NOTHING],
    ['core.fsmonitor', 'false'],
    ['credential.helper', ''],
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    // Each thread takes memory of its own.
    ['pack.threads', '2'],
    // One pack is easier to measure than many loose files.
    ['fetch.unpackLimit', '1'],
  ];
  if (token !== undefined) {
    const login = Buffer.from(`x-access-token:${token}`).toString('base64');
    // For this host alone. It is in the environment, because others can read arguments.
    config.push([`http.${remote.origin}/.extraHeader`, `Authorization: Basic ${login}`]);
  }
  const environment: Record<string, string> = {
    HOME: folder,
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: NOTHING,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: remote.protocol.replace(':', ''),
    GIT_CONFIG_COUNT: String(config.length),
  };
  for (const name of PASSED_ON) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  config.forEach(([key, value], index) => {
    environment[`GIT_CONFIG_KEY_${index}`] = key;
    environment[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return environment;
}

async function sizeOfDownload(folder: string): Promise<number> {
  const packs = join(folder, 'objects', 'pack');
  let size = 0;
  for (const name of await readdir(packs).catch(() => [])) {
    // A file can be renamed in between, and is counted the next time.
    size += (await stat(join(packs, name)).catch(() => null))?.size ?? 0;
  }
  return size;
}

type Output = (stdout: ReadableStream<Uint8Array>, stop: () => void) => Promise<void>;
type GitProcess = Bun.Subprocess<'ignore', 'pipe', 'pipe'>;

/**
 * Reaches the helpers that Git started too. One that stays behind would keep the output open,
 * and whoever reads it would wait for as long as it runs.
 */
function kill(child: GitProcess, name: 'SIGTERM' | 'SIGKILL'): void {
  try {
    if (HAS_GROUPS) process.kill(-child.pid, name);
    else child.kill(name);
  } catch {
    // Nothing is left of the group.
  }
}

interface RunLimits {
  readonly deadline: number;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal | undefined;
}

/** Runs Git once. Whatever happens, it and its helpers have ended when this settles. */
async function runGit(
  folder: string,
  environment: Record<string, string>,
  args: readonly string[],
  limits: RunLimits,
  read: Output = async (stdout) => void (await readEnd(stdout)),
): Promise<void> {
  limits.signal?.throwIfAborted();
  let child: GitProcess;
  try {
    child = Bun.spawn([...WITH_LESS_MEMORY, `--git-dir=${folder}`, ...args], {
      cwd: folder,
      env: environment,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: HAS_GROUPS,
    });
  } catch (cause) {
    throw new GitFailedError('Git could not be started.', { cause });
  }
  let isTooLarge = false;
  let isStopped = false;
  let hasSettled = false;
  let hardEnd: ReturnType<typeof setTimeout> | undefined;
  const end = (): void => {
    if (hasSettled) return;
    kill(child, 'SIGTERM');
    // What does not listen is ended the hard way.
    hardEnd ??= setTimeout(() => kill(child, 'SIGKILL'), HARD_END_AFTER_MS);
  };
  const tooLarge = (): void => {
    isTooLarge = true;
    end();
  };
  const timer = setTimeout(tooLarge, Math.max(0, limits.deadline - performance.now()));
  const { maxBytes } = limits;
  const look =
    maxBytes === undefined
      ? undefined
      : setInterval(async () => {
          if ((await sizeOfDownload(folder)) > maxBytes) tooLarge();
        }, LOOK_AGAIN_MS);
  limits.signal?.addEventListener('abort', end);
  try {
    const [, errors, code] = await Promise.all([
      read(child.stdout, () => {
        isStopped = true;
        end();
      }),
      readEnd(child.stderr),
      child.exited,
    ]);
    limits.signal?.throwIfAborted();
    if (isStopped) return;
    if (isTooLarge || (maxBytes !== undefined && (await sizeOfDownload(folder)) > maxBytes)) {
      throw new HistoryTooLargeError('The history is over the limit.');
    }
    if (code !== 0) {
      if (/out of memory/i.test(errors)) {
        throw new HistoryTooLargeError('The history needs more memory than the limit.');
      }
      throw new GitFailedError(`git ${args[0]} ended with ${code}: ${errors}`);
    }
  } finally {
    clearTimeout(timer);
    clearInterval(look);
    if (child.exitCode === null) end();
    await child.exited;
    hasSettled = true;
    limits.signal?.removeEventListener('abort', end);
    clearTimeout(hardEnd);
    // A helper can have closed its output and still write to the folder.
    kill(child, 'SIGKILL');
  }
}

/** The last words of a stream, however much there is before them. */
async function readEnd(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of stream) {
    text = (text + decoder.decode(chunk, { stream: true })).slice(-MAX_ERROR_LENGTH);
  }
  return text.trim();
}

/** Cuts a stream at every NUL. `onPart` says whether to go on. */
async function readParts(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onPart: (part: string) => boolean,
): Promise<boolean> {
  const decoder = new TextDecoder();
  let rest = '';
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) return false;
    const parts = (rest + decoder.decode(chunk, { stream: true })).split('\0');
    rest = parts.pop() ?? '';
    for (const part of parts) if (!onPart(part)) return false;
    if (rest.length > MAX_LOG_TOKEN_LENGTH) return false;
  }
  return true;
}

// An empty part starts a commit, which no path can be.
const LOG_FORMAT = '--format=%x00%H%x00%ct%x00%an%x00%ae%x00%s';

/** Puts the parts of `git log -z --name-only` together to commits. */
function commitReader(onCommit: (commit: GitCommit) => void) {
  let fields: string[] | null = null;
  let files: string[] = [];
  const finish = (): void => {
    const [sha = '', at = '', name = '', email = '', title = ''] = fields ?? [];
    if (sha !== '') onCommit({ sha, at: Number(at), name, email, title, files });
    files = [];
  };
  return {
    /** Says whether the part was a file. */
    read(part: string): boolean {
      if (fields !== null && fields.length < 5) {
        fields.push(part);
        return false;
      }
      if (part === '') {
        finish();
        fields = [];
        return false;
      }
      // Git puts a line break between a commit and its first file.
      files.push(files.length === 0 && part.startsWith('\n') ? part.slice(1) : part);
      return true;
    },
    finish,
  };
}

/** With an `@`, because Git reads a low number as something other than seconds. */
const sinceArgument = (option: string, since: number): string => `--${option}=@${since} +0000`;

const FETCH_OPTIONS = ['--quiet', '--no-tags', '--no-recurse-submodules', '--filter=blob:none'];

async function download(
  folder: string,
  environment: Record<string, string>,
  query: GitHistoryQuery,
  limits: GitLimits,
): Promise<{ since: number; until: number; hasEveryCommit: boolean }> {
  const { head, remote, signal } = query;
  const { maxBytes } = limits;
  let deadline = performance.now() + limits.downloadMs;
  const fetch = (...depth: string[]): Promise<void> =>
    runGit(
      folder,
      environment,
      ['fetch', ...FETCH_OPTIONS, ...depth, 'origin', `+${head}:refs/heads/open`],
      { deadline, maxBytes, signal },
    );

  const prepare = async (): Promise<void> => {
    const quick = { deadline, signal };
    await runGit(folder, environment, ['init', '--quiet', '--bare', '--template='], quick);
    await runGit(folder, environment, ['remote', 'add', 'origin', remote], quick);
  };

  await prepare();
  await fetch('--depth=1');
  let committed = '';
  await runGit(
    folder,
    environment,
    ['show', '--no-patch', '--format=%ct', head],
    { deadline, signal },
    async (stdout) => {
      committed = await readEnd(stdout);
    },
  );
  if (!/^\d+$/.test(committed)) throw new GitFailedError('The open commit has no date.');
  const until = secondInRange(Number(committed));
  const since = Math.max(1, until - HISTORY_DAYS * 24 * 60 * 60);
  /** Whether every commit of the counted days is there with its parents. */
  const hasEveryCommit = async (): Promise<boolean> => {
    const cut = await cutCommits(folder);
    let hasParents = true;
    await runGit(
      folder,
      environment,
      ['log', '-z', '--format=%H', sinceArgument('since', since), head],
      { deadline, signal },
      async (stdout, stop) => {
        hasParents = await readParts(stdout, limits.maxPrintedBytes, (sha) => !cut.has(sha));
        if (!hasParents) stop();
      },
    );
    return hasParents;
  };
  /** When a step is too much, everything from before it is still there to be counted. */
  const fetchTheRest = async (steps: readonly string[]): Promise<boolean> => {
    try {
      for (const step of steps) {
        if (await hasEveryCommit()) return true;
        await fetch(step);
      }
      return await hasEveryCommit();
    } catch (error) {
      if (error instanceof HistoryTooLargeError) return false;
      throw error;
    }
  };
  try {
    await fetch(sinceArgument('shallow-since', since));
  } catch (error) {
    if (!(error instanceof HistoryTooLargeError)) throw error;
    deadline = performance.now() + limits.cutDownloadMs;
    // What is there already would count as part of the shorter download.
    await rm(folder, { recursive: true, maxRetries: 3 });
    await mkdir(folder, { mode: 0o700 });
    await prepare();
    await fetch(FIRST_CUT_DEPTH);
    return { since, until, hasEveryCommit: await fetchTheRest(LATER_CUT_DEPTHS) };
  }
  return { since, until, hasEveryCommit: await fetchTheRest(DEEPER) };
}

/** A file in a list of Git. Links and submodules have other modes, and gitg shows neither. */
const LISTED_FILE = /^100(?:644|755) [^\t]*\t/;

/** Commits whose parents are not there, so what they changed is not known. */
async function cutCommits(folder: string): Promise<ReadonlySet<string>> {
  const text = await readFile(join(folder, 'shallow'), 'utf8').catch(() => '');
  return new Set(text.split('\n').filter(Boolean));
}

/** What the commits before `head` changed, counted for every file that gitg shows. */
export async function readGitHistory(query: GitHistoryQuery): Promise<GitHistory> {
  const limits: GitLimits = { ...GIT_LIMITS, ...query.limits };
  const folder = await mkdtemp(join(tmpdir(), 'gitg-history-'));
  try {
    const online = gitEnvironment(folder, new URL(query.remote), query.token);
    const downloaded = await download(folder, online, query, limits);
    const { since, until } = downloaded;

    // From here on a missing object is an error. Git would download it without asking.
    const offline = {
      ...gitEnvironment(folder, new URL(query.remote), undefined),
      GIT_ALLOW_PROTOCOL: 'none',
    };
    const counting = { deadline: performance.now() + limits.countMs, signal: query.signal };
    const paths: string[] = [];
    let listed = 0;
    let hasAllPaths = false;
    await runGit(
      folder,
      offline,
      ['ls-tree', '-r', '-z', query.head],
      counting,
      async (stdout, stop) => {
        hasAllPaths = await readParts(stdout, limits.maxPrintedBytes, (entry) => {
          const about = LISTED_FILE.exec(entry)?.[0];
          if (about !== undefined) paths.push(entry.slice(about.length));
          listed += 1;
          return listed < limits.maxPaths;
        });
        if (!hasAllPaths) stop();
      },
    );
    const shown = query.shownFiles(paths);
    const cut = await cutCommits(folder);
    const counter = createHistoryCounter((path) => shown.has(path));
    let hasReadAll = false;
    let seen = 0;
    const commits = commitReader((commit) => {
      seen += 1;
      if (!cut.has(commit.sha)) counter.add(commit);
    });
    let changes = 0;
    const log = runGit(
      folder,
      offline,
      // A merge adds nothing that its own commits did not change. Without looking for renames
      // no contents are needed, and a moved file starts again at its new path.
      [
        'log',
        '-z',
        '--no-merges',
        '--no-renames',
        '--name-only',
        sinceArgument('since', since),
        LOG_FORMAT,
        query.head,
      ],
      counting,
      async (stdout, stop) => {
        hasReadAll = await readParts(stdout, limits.maxPrintedBytes, (part) => {
          if (commits.read(part)) changes += 1;
          return changes < limits.maxChanges && seen < limits.maxCommits;
        });
        if (!hasReadAll) stop();
      },
    );
    await log.catch((error: unknown) => {
      if (!(error instanceof HistoryTooLargeError)) throw error;
      hasReadAll = false;
    });
    // When it ended early, the last commit can be missing some of its files.
    if (hasReadAll) commits.finish();
    const counts = counter.finish();
    const isComplete = downloaded.hasEveryCommit && hasReadAll && hasAllPaths;
    // Otherwise it would look as if nothing had changed.
    if (!isComplete && counts.commits === 0) {
      throw new HistoryTooLargeError('No commit could be counted within the limits.');
    }
    return {
      ...counts,
      since: new Date(since * 1000).toISOString(),
      until: new Date(until * 1000).toISOString(),
      isComplete,
    };
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
