export { type ImportLine, type ImportTarget, importLines } from './lib/import-lines';

/** A file, or one line of it, on GitHub at one commit. */
export function githubFileUrl(
  repository: { readonly owner: string; readonly repo: string },
  commitSha: string,
  path: string,
  line?: number,
): string {
  const parts = [repository.owner, repository.repo, 'blob', commitSha, ...path.split('/')];
  const url = `https://github.com/${parts.map(encodeURIComponent).join('/')}`;
  return line === undefined ? url : `${url}#L${line}`;
}
