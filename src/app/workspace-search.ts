import { z } from 'zod';

/**
 * Search parameters shared by repository and legacy analysis links. Invalid values fall
 * back to `undefined` so a malformed link still opens cleanly.
 */
export const workspaceSearchSchema = z.object({
  view: z.enum(['graph', 'summary']).optional().catch(undefined),
  node: z.string().optional().catch(undefined),
  kinds: z.string().optional().catch(undefined),
  classes: z.string().optional().catch(undefined),
  colorBy: z.enum(['community', 'complexity']).optional().catch(undefined),
  sizeBy: z.enum(['imports', 'complexity']).optional().catch(undefined),
  scope: z.enum(['all', 'near', 'impact']).optional().catch(undefined),
  trace: z.string().optional().catch(undefined),
  layout: z.enum(['map', 'layers']).optional().catch(undefined),
});

export type WorkspaceSearch = z.infer<typeof workspaceSearchSchema>;

export interface RepositoryAddress {
  readonly owner: string;
  readonly repo: string;
  readonly sha?: string;
}

export function repositoryLocation(address: RepositoryAddress, view: 'summary' | 'graph') {
  const { owner, repo, sha } = address;
  if (sha !== undefined) {
    return {
      to:
        view === 'graph'
          ? ('/$owner/$repo/commit/$sha/graph' as const)
          : ('/$owner/$repo/commit/$sha' as const),
      params: { owner, repo, sha },
    };
  }
  return {
    to: view === 'graph' ? ('/$owner/$repo/graph' as const) : ('/$owner/$repo' as const),
    params: { owner, repo },
  };
}

// Paths are easier to read than storage keys. Keep explicit keys for packages,
// folders and unusual file paths that look like a key themselves.
const typedNode = /^(repo|file|package|folder):/;
export function nodeKey(value: string | undefined): string | undefined {
  return value === undefined || typedNode.test(value) ? value : `file:${value}`;
}

function nodePath(key: string | undefined): string | undefined {
  if (!key?.startsWith('file:') || typedNode.test(key.slice(5))) return key;
  return key.slice(5);
}

export function workspaceLocation(
  id: string,
  address: RepositoryAddress | undefined,
  view: 'summary' | 'graph',
  search: WorkspaceSearch,
) {
  if (!address)
    return {
      to: '/analyses/$analysisId' as const,
      params: { analysisId: id },
      search: { ...search, view },
    };
  return {
    ...repositoryLocation(address, view),
    search: {
      ...search,
      view: undefined,
      node: nodePath(search.node),
      trace: nodePath(search.trace),
    },
  };
}
