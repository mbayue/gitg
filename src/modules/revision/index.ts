import type { AnalysisView, RevisionItem, RevisionKind } from '@/api/contracts';

/**
 * Branches, tags and commits as a person sees and picks them. Everything here is
 * pure; `modules/api` reads the lists.
 */

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;
const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/i;

type Opened = Pick<AnalysisView, 'ref' | 'commitSha'>;

/** Whether an `Analysis` was opened by its commit, not by the name of a branch or tag. */
export function isOpenedByCommit({ ref, commitSha }: Opened): boolean {
  return COMMIT_PATTERN.test(ref) && commitSha.startsWith(ref.toLowerCase());
}

/** Which `Revision` an `Analysis` shows: `main at commit 7352a0a`, or `commit 7352a0a`. */
export function revisionText(opened: Opened): string {
  const commit = `commit ${opened.commitSha.slice(0, 7)}`;
  return isOpenedByCommit(opened) ? commit : `${opened.ref} at ${commit}`;
}

/**
 * The commit SHA somebody typed, or `null` for a name. A branch or tag can look like
 * a short SHA, so among those only a full one counts.
 */
export function typedCommit(typed: string, kind: RevisionKind): string | null {
  const pattern = kind === 'commit' ? COMMIT_PATTERN : FULL_COMMIT_PATTERN;
  return pattern.test(typed) ? typed.toLowerCase() : null;
}

/**
 * What Enter opens: what was typed, or the only entry left when it starts like that.
 * Never one that only contains it, and none while there can be others.
 */
export function enteredRevision(
  matches: readonly RevisionItem[],
  text: string,
  kind: RevisionKind,
  found: 'looking' | 'some' | 'all',
): Pick<RevisionItem, 'ref' | 'sha'> | null {
  const typed = text.trim();
  const exact = matches.find(({ ref }) => ref === typed);
  if (exact !== undefined) return exact;

  const commit = typedCommit(typed, kind);
  if (commit !== null) {
    // A title can mention it too, and several names can be at one commit.
    const listed = new Set(matches.map(({ sha }) => sha).filter((sha) => sha?.startsWith(commit)));
    const [sha] = listed;
    if (!sha) return { ref: typed, sha: commit };
    return listed.size === 1 ? { ref: sha, sha } : null;
  }

  if (found === 'looking') return null;
  const [only, another] = matches;
  if (only === undefined) {
    const ref = typedRevision(matches, text, kind);
    return ref === null ? null : { ref, sha: null };
  }
  if (another !== undefined || found === 'some') return null;
  const wanted = typed.toLowerCase();
  const { ref, sha, title } = only;
  if (title !== null || ref.toLowerCase().startsWith(wanted)) return only;
  const isItsCommit = COMMIT_PATTERN.test(typed) && sha?.startsWith(wanted);
  return isItsCommit && sha !== null ? { ref: sha, sha } : null;
}

/** The entries with `text` in their name or title, or with a commit that starts with it. */
export function matchRevisions(
  items: readonly RevisionItem[],
  text: string,
): readonly RevisionItem[] {
  const wanted = text.trim().toLowerCase();
  if (wanted === '') return items;
  return items.filter(
    ({ ref, sha, title }) =>
      (title ?? ref).toLowerCase().includes(wanted) ||
      (wanted.length >= 4 && sha?.startsWith(wanted) === true),
  );
}

/** Two lists as one, each `Revision` once. */
export function joinRevisions(
  first: readonly RevisionItem[],
  second: readonly RevisionItem[],
): readonly RevisionItem[] {
  const known = new Set(first.map(({ ref }) => ref));
  return [...first, ...second.filter(({ ref }) => !known.has(ref))];
}

/**
 * What was typed, when it can be opened although no list has it: an old commit, or
 * a name from another list. `null` when it is in the list, or cannot be a name.
 */
export function typedRevision(
  matches: readonly RevisionItem[],
  text: string,
  kind: RevisionKind,
): string | null {
  const typed = text.trim();
  const wanted = typed.toLowerCase();
  const isListed = matches.some(
    ({ ref, sha }) =>
      ref.toLowerCase() === wanted || (COMMIT_PATTERN.test(typed) && sha?.startsWith(wanted)),
  );
  if (typed === '' || /\s/.test(typed) || isListed) return null;
  // Words in the search for a commit are about its message.
  return kind !== 'commit' || COMMIT_PATTERN.test(typed) ? typed : null;
}
