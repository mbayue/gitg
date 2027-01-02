export { type ImportLine, type ImportTarget, importLines } from './lib/import-lines';

interface GitHubRepository {
  readonly owner: string;
  readonly repo: string;
}

/** A file, or one line of it, on GitHub at one commit. */
export function githubFileUrl(
  repository: GitHubRepository,
  commitSha: string,
  path: string,
  line?: number,
): string {
  const url = onGitHub(repository, 'blob', commitSha, ...path.split('/'));
  return line === undefined ? url : `${url}#L${line}`;
}

function onGitHub(repository: GitHubRepository, ...parts: readonly string[]): string {
  const all = [repository.owner, repository.repo, ...parts];
  return `https://github.com/${all.map(encodeURIComponent).join('/')}`;
}

/** One commit on GitHub. */
export const githubCommitUrl = (repository: GitHubRepository, sha: string): string =>
  onGitHub(repository, 'commit', sha);

/** Every commit on GitHub that changed a file, up to this one. */
export const githubCommitsUrl = (
  repository: GitHubRepository,
  commitSha: string,
  path: string,
): string => onGitHub(repository, 'commits', commitSha, ...path.split('/'));
