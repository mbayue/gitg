import { z } from 'zod/v4-mini';

/**
 * Search parameters shared by repository and legacy analysis links. Invalid values fall
 * back to `undefined` so a malformed link still opens cleanly.
 */
export const workspaceSearchSchema = z.object({
  /** `graph` shows the flowers and `files` the list beside them. */
  view: z.catch(z.optional(z.enum(['graph', 'files', 'summary'])), undefined),
  node: z.catch(z.optional(z.string()), undefined),
  /** A line of the file in `node`, counted from 1. */
  line: z.catch(z.optional(z.int().check(z.positive())), undefined),
  kinds: z.catch(z.optional(z.string()), undefined),
  classes: z.catch(z.optional(z.string()), undefined),
  colorBy: z.catch(z.optional(z.enum(['commits', 'community', 'complexity', 'type'])), undefined),
  /** What each flower is in Bloom; a folder when this is absent. */
  plant: z.catch(z.optional(z.enum(['package', 'community'])), undefined),
  sizeBy: z.catch(z.optional(z.enum(['imports', 'complexity'])), undefined),
  scope: z.catch(z.optional(z.enum(['all', 'near', 'impact'])), undefined),
  trace: z.catch(z.optional(z.string()), undefined),
  layout: z.catch(z.optional(z.enum(['map', 'layers'])), undefined),
  /** The commit SHA that the open one is compared with. */
  compare: z.catch(z.optional(z.string().check(z.regex(/^[0-9a-f]{7,40}$/i))), undefined),
  /** The pull request that the comparison is of. */
  pull: z.catch(z.optional(z.int().check(z.positive(), z.lte(999_999_999))), undefined),
});

export type WorkspaceView = 'summary' | 'graph';

export type WorkspaceSearch = z.infer<typeof workspaceSearchSchema>;

/** How Bloom's picture looks, which stays the same on the way to another view, file or commit. */
export const pictureSearch = ({
  plant,
  colorBy,
  classes,
  compare,
  pull,
}: WorkspaceSearch): Pick<
  WorkspaceSearch,
  'plant' | 'colorBy' | 'classes' | 'compare' | 'pull'
> => ({
  ...(plant && { plant }),
  ...(colorBy && { colorBy }),
  ...(classes && { classes }),
  ...(compare && { compare }),
  ...(compare && pull && { pull }),
});

export interface RepositoryAddress {
  readonly owner: string;
  readonly repo: string;
  readonly sha?: string;
}

export function repositoryLocation(address: RepositoryAddress, view: WorkspaceView) {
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
  view: WorkspaceView | 'files',
  search: WorkspaceSearch,
) {
  if (!address)
    return {
      to: '/analyses/$analysisId' as const,
      params: { analysisId: id },
      search: { ...search, view },
    };
  return {
    ...repositoryLocation(address, view === 'files' ? 'graph' : view),
    search: {
      ...search,
      view: view === 'files' ? view : undefined,
      node: nodePath(search.node),
      trace: nodePath(search.trace),
    },
  };
}
