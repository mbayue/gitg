/**
 * Decides who may read a history, downloads each one once, and keeps it for a while. The
 * `Repository` is looked up first on every request, so that one that became private or went
 * away is not shown from memory.
 */

import { ApiProblemError } from '@server/lib/http/problem';
import { redactSecrets } from '@server/lib/logger';
import {
  cacheKey,
  cacheScope,
  PRIVATE_SNAPSHOT_TTL_MS,
  PUBLIC_SNAPSHOT_TTL_MS,
  type RepositoryService,
  shownPaths,
} from '@server/modules/repositories';
import { isMockRepository } from '@server/modules/repositories/github-client';
import { LRUCache } from 'lru-cache';
import type { Logger } from 'pino';
import {
  GitFailedError,
  type GitHistory,
  type GitLimits,
  HistoryTooLargeError,
  readGitHistory,
} from './git';
import { readMockHistory } from './mock';

/** Downloads at the same time. Each one is a process of its own, with a folder on disk. */
const MAX_DOWNLOADS = 3;
const MAX_KEPT_HISTORIES = 200;
const MAX_KEPT_BYTES = 64 * 1024 * 1024;
/** Only endless paths, or tens of thousands of different commits, take more than this. */
const MAX_HISTORY_BYTES = 16 * 1024 * 1024;
const RETRY_AFTER_SECONDS = 5;

export interface RepositoryHistoryQuery {
  readonly owner: string;
  readonly repo: string;
  /** The full commit SHA that is open. */
  readonly head: string;
  /** Optional per-request GitHub token (`x-github-token`). */
  readonly token?: string | undefined;
}

export interface RepositoryHistory extends GitHistory {
  readonly private: boolean;
  readonly head: string;
}

export interface HistoryService {
  /** What the commits of the last 90 days before `head` changed. */
  getHistory(query: RepositoryHistoryQuery): Promise<RepositoryHistory>;
  /** Ends what is being read, and resolves once no process or folder of it is left. */
  stop(): Promise<void>;
}

export interface HistoryServiceOptions {
  readonly repositoryService: Pick<RepositoryService, 'resolveRepository'>;
  /** Tells the private histories of different tokens apart; never logged. */
  readonly hmacSecret: string;
  readonly logger?: Logger | undefined;
  readonly now?: (() => number) | undefined;
  /** Where Git downloads from. Only tests set it, to read from a folder. */
  readonly remoteOf?: ((owner: string, repo: string) => string) | undefined;
  readonly limits?: Partial<GitLimits> | undefined;
}

const onGitHub = (owner: string, repo: string): string =>
  `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;

/** Its texts are cut from all that Git printed, which would stay in memory along with them. */
const withOwnTexts = (history: GitHistory): GitHistory => JSON.parse(JSON.stringify(history));

/** Tells a history that is too large from GitHub being slow, which is a 504 too. */
const TOO_LARGE_TYPE = 'https://gitg.xyz/problems/history-too-large';

/** About how much memory a history takes. */
const sizeOf = ({ files, latest }: GitHistory): number =>
  1 +
  files.reduce((sum, { path, latest }) => sum + 150 + path.length * 2 + latest.length * 8, 0) +
  latest.reduce((sum, { title, author }) => sum + 250 + (title.length + author.length) * 2, 0);

export function createHistoryService(options: HistoryServiceOptions): HistoryService {
  const { repositoryService, hmacSecret, logger, limits } = options;
  const now = options.now ?? Date.now;
  const remoteOf = options.remoteOf ?? onGitHub;
  const kept = new LRUCache<string, { history: GitHistory; expiresAt: number }>({
    max: MAX_KEPT_HISTORIES,
    maxSize: MAX_KEPT_BYTES,
    sizeCalculation: ({ history }) => sizeOf(history),
  });
  const running = new Map<string, Promise<GitHistory>>();
  const stopping = new AbortController();
  const stopped = (): ApiProblemError => new ApiProblemError(503, 'The server is stopping.');

  async function read(
    { owner, repo, head }: RepositoryHistoryQuery,
    token: string | undefined,
    isPrivate: boolean,
  ): Promise<GitHistory> {
    const startedAt = performance.now();
    // What is logged here never names a private repository.
    const about = isPrivate ? { private: true } : { owner, repo, head };
    try {
      const remote = remoteOf(owner, repo);
      const history = withOwnTexts(
        await readGitHistory({
          remote,
          head,
          token,
          limits,
          shownFiles: shownPaths,
          signal: stopping.signal,
        }),
      );
      if (sizeOf(history) > MAX_HISTORY_BYTES) {
        throw new HistoryTooLargeError('The answer would be over the limit.');
      }
      logger?.info(
        {
          ...about,
          commits: history.commits,
          isComplete: history.isComplete,
          durationMs: Math.round(performance.now() - startedAt),
        },
        'read repository history',
      );
      return history;
    } catch (error) {
      if (stopping.signal.aborted) throw stopped();
      if (error instanceof HistoryTooLargeError) {
        logger?.warn(about, 'repository history is over the limit');
        throw new ApiProblemError(504, 'The history is too large to be read in time.', {
          type: TOO_LARGE_TYPE,
          title: 'History Too Large',
        });
      }
      if (!(error instanceof GitFailedError)) throw error;
      // What Git says can name the repository.
      const reason = isPrivate ? undefined : redactSecrets(error.message);
      logger?.error({ ...about, reason }, 'repository history could not be read');
      throw new ApiProblemError(502, 'The history could not be downloaded from GitHub.');
    }
  }

  return {
    async getHistory(query) {
      const { owner, repo } = query;
      const head = query.head.toLowerCase();
      const { repository } = await repositoryService.resolveRepository({
        owner,
        repo,
        ref: head,
        ...(query.token !== undefined && { token: query.token }),
      });
      const about = { private: repository.private, head };
      if (isMockRepository(owner, repo)) return { ...about, ...readMockHistory(head) };

      // Everybody reads the same public history, so a token is only used when it is needed.
      const token = repository.private ? query.token?.trim() : undefined;
      const key = cacheKey(owner, repo, head, cacheScope(repository, token ?? null, hmacSecret));
      const known = kept.get(key);
      if (known !== undefined && known.expiresAt > now()) return { ...about, ...known.history };

      let pending = running.get(key);
      if (pending === undefined) {
        if (stopping.signal.aborted) throw stopped();
        if (running.size >= MAX_DOWNLOADS) {
          throw new ApiProblemError(
            503,
            'Other histories are being read right now. Try again in a moment.',
            { headers: { 'retry-after': String(RETRY_AFTER_SECONDS) } },
          );
        }
        pending = read({ owner, repo, head }, token, repository.private)
          .then((history) => {
            // Kept before it stops running, so that nobody in between downloads it again.
            const lifetime = repository.private ? PRIVATE_SNAPSHOT_TTL_MS : PUBLIC_SNAPSHOT_TTL_MS;
            kept.set(key, { history, expiresAt: now() + lifetime });
            return history;
          })
          .finally(() => running.delete(key));
        running.set(key, pending);
      }
      return { ...about, ...(await pending) };
    },
    async stop() {
      stopping.abort();
      await Promise.allSettled(running.values());
    },
  };
}
