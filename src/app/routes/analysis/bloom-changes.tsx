import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useId, useMemo, useState } from 'react';
import type { AnalysisView, FileChange, RepositoryChanges } from '@/api/contracts';
import { analysisQueryKey, shortSha, startFailure, useStartAnalysis } from '@/modules/analysis';
import { getAnalysis, getAnalysisGraph, getSavedRepository } from '@/modules/api';
import { type Bloom, type GardenFlower, linkCount, type Place } from '@/modules/bloom';
import {
  type BloomChanges,
  compareImports,
  countChanges,
  countWords,
  type FallenFile,
} from '@/modules/changes';
import { currentToken, useCredentialStore } from '@/modules/credential';
import { type ParsedGraph, parseGraphBody } from '@/modules/graph';
import { formatRelativeTime } from '@/modules/recent';
import { ConnectedFlowers, count, FileRows, type PanelProps, type Row, Rows } from './bloom-panel';
import { PullAbout } from './bloom-pull';
import { useOpenRevision } from './use-open-revision';

/** How often a started `Analysis` is asked whether it is done. */
const ASK_AGAIN_MS = 1500;

/** The files that are gone and were in this place. */
export function fallenIn(changes: BloomChanges, place: Place): readonly FallenFile[] {
  if (place.parent === null) return changes.fallen;
  const here = new Set(place.files);
  return changes.fallen.filter(({ near }) => near !== null && here.has(near));
}

function sinceWords({ relation, from }: RepositoryChanges): string {
  const prefix = relation === 'behind' || relation === 'unrelated' ? 'compared with' : 'since';
  return `${prefix} commit ${shortSha(from)}`;
}

/** How one file is different, for the title beside its petal. */
export function changeOfFile(
  changes: BloomChanges | null,
  file: number | null,
  comparison: RepositoryChanges | undefined,
): string | undefined {
  const change = file === null ? undefined : changes?.changeOf.get(file);
  if (file === null || change === undefined || comparison === undefined) return undefined;
  const since = sinceWords(comparison);
  if (change !== 'moved') return `${change === 'new' ? 'New' : 'Edited'} ${since}`;
  return `Moved here from ${changes?.movedFrom.get(file) ?? ''} ${since}`;
}

/** That only the other commit has a file, for the title beside its flower. */
export const goneWords = ({ relation, from }: RepositoryChanges): string =>
  relation === 'behind' || relation === 'unrelated'
    ? `Only in commit ${shortSha(from)}, and shown as it is there`
    : `Removed since commit ${shortSha(from)}, and shown as it was there`;

/** What the picture says while two commits are compared. */
export function changesLabel(changes: BloomChanges, place: Place): string {
  const words = countWords(countChanges(changes, place.files, fallenIn(changes, place).length));
  return words === '' ? 'Nothing here changed.' : `Files lit up by their change: ${words}.`;
}

/** The commits that are compared, and how the open one stands to the other. */
function aboutCommits({ relation, base, from }: RepositoryChanges): string {
  const other = `commit ${shortSha(base.sha)}`;
  switch (relation) {
    case 'behind':
      return `The open commit is older than ${other}. Swap the two to see what was added since.`;
    case 'diverged':
      return `This and ${other} both went on after commit ${shortSha(from)}. Only what this side changed since then is shown.`;
    case 'unrelated':
      return `This and ${other} share no history, so all of their files are compared.`;
    default:
      return '';
  }
}

/** New and lost `Import`s, which need the `Analysis` of both commits. */
function ImportChanges({
  view,
  graph,
  changes,
}: {
  readonly view: AnalysisView;
  readonly graph: ParsedGraph;
  readonly changes: RepositoryChanges;
}): ReactNode {
  const { owner, repo } = view.repository;
  const { from } = changes;
  const epoch = useCredentialStore((state) => state.epoch);
  const startAnalysis = useStartAnalysis();
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const saved = useQuery({
    queryKey: ['repository', `${owner}/${repo}`, epoch, from],
    queryFn: ({ signal }) =>
      getSavedRepository(owner, repo, from, { token: currentToken(), signal }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const running = useQuery({
    queryKey: analysisQueryKey(started ?? '', epoch),
    queryFn: ({ signal }) => getAnalysis(started ?? '', { token: currentToken(), signal }),
    enabled: started !== null,
    refetchInterval: ({ state }) => {
      if (state.status === 'error') return false;
      const status = state.data?.data.status;
      return status === 'completed' || status === 'failed' || status === 'cancelled'
        ? false
        : ASK_AGAIN_MS;
    },
  });
  const status = started === null ? undefined : running.data?.data.status;
  const id = status === 'completed' ? started : (saved.data?.data.latestAnalysis?.id ?? null);
  const before = useQuery({
    queryKey: ['analysis-graph', id ?? '', epoch],
    queryFn: ({ signal }) => getAnalysisGraph(id ?? '', { token: currentToken(), signal }),
    enabled: id !== null,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const imports = useMemo(
    () =>
      before.data === undefined
        ? null
        : compareImports(parseGraphBody(before.data), graph, changes),
    [before.data, graph, changes],
  );

  async function analyze(): Promise<void> {
    if (starting) return;
    setStarting(true);
    setMessage(null);
    setStarted(null);
    try {
      const { analysisId } = await startAnalysis({ owner, repo, ref: from });
      setStarted(analysisId);
    } catch (error) {
      setMessage(startFailure(error).message);
    } finally {
      setStarting(false);
    }
  }

  if (imports !== null) {
    const isPartial = before.data?.truncated === true || graph.truncated;
    return (
      <p role="status">
        {imports.added + imports.gone === 0
          ? 'The imports between files are the same.'
          : imports.added === 0
            ? `${count(imports.gone, 'import')} gone.`
            : `${count(imports.added, 'new import')}${imports.gone === 0 ? '' : `, ${NUMBER_FORMAT.format(imports.gone)} gone`}.`}
        {isPartial && ' Some files are over the limit, so there can be more.'}
      </p>
    );
  }
  const unread = id !== null && before.isError ? before : running.isError ? running : null;
  if (unread !== null) {
    return (
      <p>
        The imports could not be compared.{' '}
        <button type="button" className="bloom-inline" onClick={() => void unread.refetch()}>
          Try again
        </button>
      </p>
    );
  }
  if (saved.isPending || id !== null) return <p role="status">Comparing the imports…</p>;
  if (starting || (started !== null && status !== 'failed' && status !== 'cancelled')) {
    return <p role="status">Analyzing commit {shortSha(from)} to compare the imports…</p>;
  }
  return (
    <div>
      {(message !== null || status !== undefined) && (
        <p role="alert" className="mb-1">
          {message ?? `Commit ${shortSha(from)} could not be analyzed.`}
        </p>
      )}
      <button type="button" className="bloom-link" onClick={() => void analyze()}>
        Compare the imports too
      </button>
      <p className="bloom-small">
        This analyzes commit {shortSha(from)}, and counts as one of your analyses.
      </p>
    </div>
  );
}

const HEADINGS: Readonly<Record<FileChange, string>> = {
  new: 'New',
  edited: 'Edited',
  moved: 'Moved',
  removed: 'Removed',
};

function Section({
  change,
  files,
  children,
}: {
  readonly change: FileChange;
  readonly files: number;
  readonly children: ReactNode;
}): ReactNode {
  const id = useId();
  if (files === 0) return null;
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="bloom-heading">
        {HEADINGS[change]}{' '}
        <span className="bloom-heading-count">{NUMBER_FORMAT.format(files)}</span>
      </h2>
      {children}
    </section>
  );
}

const NUMBER_FORMAT = new Intl.NumberFormat();

/** The changed files of this place by their change, the most connected first. */
function filesByChange(bloom: Bloom, place: Place, { changeOf }: BloomChanges) {
  const files = { new: [] as number[], edited: [] as number[], moved: [] as number[] };
  for (const file of place.files) {
    const change = changeOf.get(file);
    if (change !== undefined) files[change].push(file);
  }
  const byLinks = (a: number, b: number): number =>
    linkCount(bloom, b) - linkCount(bloom, a) || a - b;
  for (const list of Object.values(files)) list.sort(byLinks);
  return files;
}

/** What changed in one sentence and what it is compared with, under the name of the `Repository`. */
export function ChangesLead({
  place,
  view,
  changes,
  pull,
  read,
}: {
  readonly place: Place;
  readonly view: AnalysisView;
  readonly changes: RepositoryChanges;
  /** The number of the pull request that the comparison is of. */
  readonly pull: number | undefined;
  readonly read: BloomChanges;
}): ReactNode {
  const counts = countChanges(read, place.files, fallenIn(read, place).length);
  const total = counts.new + counts.edited + counts.moved + counts.removed;
  const { base } = changes;
  const when = base.committedAt === null ? '' : formatRelativeTime(base.committedAt, Date.now());
  return (
    <div className="changes-lead">
      {pull !== undefined && <PullAbout view={view} number={pull} />}
      <p className="bloom-lead">
        {total === 0
          ? 'No file here is different.'
          : `${count(total, 'file')} changed: ${countWords(counts)}.`}
      </p>
      {pull === undefined && (base.title !== null || when !== '') && (
        <p className="bloom-small">
          {changes.relation === 'ahead' ? 'Since' : 'Compared with'}{' '}
          <span translate="no">{base.title === null ? shortSha(base.sha) : `“${base.title}”`}</span>
          {when !== '' && `, ${when.toLowerCase() === 'yesterday' ? 'yesterday' : when}`}
        </p>
      )}
    </div>
  );
}

/** What is different from another commit, in words: counts, flowers and every file. */
export function ChangesPanel({
  bloom,
  paint,
  actions,
  place,
  view,
  graph,
  changes,
  read,
  reachCount,
  onOpenReach,
  onOpenGone,
}: PanelProps & {
  readonly place: Place;
  readonly view: AnalysisView;
  readonly graph: ParsedGraph;
  readonly changes: RepositoryChanges;
  readonly read: BloomChanges;
  /** Files that everything different can reach; `null` when that is not worked out here. */
  readonly reachCount: number | null;
  readonly onOpenReach: () => void;
  readonly onOpenGone: (path: string) => void;
}): ReactNode {
  const isRoot = place.parent === null;
  const files = useMemo(() => filesByChange(bloom, place, read), [bloom, place, read]);
  const fallen = useMemo(() => fallenIn(read, place), [read, place]);
  const counts = countChanges(read, place.files, fallen.length);
  const total = counts.new + counts.edited + counts.moved + counts.removed;
  const { base } = changes;
  const { opening, message, open } = useOpenRevision(view, view.commitSha);
  const about = aboutCommits(changes);
  const flowers = useMemo(
    () =>
      (place.garden?.flowers ?? [])
        .map((flower) => ({
          flower,
          changed: flower.files.filter((file) => read.changeOf.has(file)).length,
        }))
        .filter(({ changed }) => changed > 0)
        .sort((a, b) => b.changed - a.changed || a.flower.index - b.flower.index),
    [place, read],
  );
  const flowerRow = ({
    flower,
    changed,
  }: {
    readonly flower: GardenFlower;
    readonly changed: number;
  }): Row => ({
    key: String(flower.index),
    name: flower.name,
    path: flower.title,
    value: `${NUMBER_FORMAT.format(changed)} of ${count(flower.files.length, 'file')}`,
    color: paint.ofFlower(flower),
    onOpen: () => actions.openFlower(place, flower),
  });
  const movedRow = (file: number): Row => ({
    key: bloom.files[file]?.key ?? String(file),
    name: bloom.files[file]?.path ?? '',
    under: `from ${read.movedFrom.get(file) ?? ''}`,
    color: paint.ofFile(file),
    onOpen: () => actions.openFile(file),
    onPoint: (isPointed) => actions.pointAt(isPointed ? file : null),
  });
  return (
    <>
      {!isRoot && (
        <p className="bloom-lead">
          {total === 0
            ? 'Nothing changed in this flower.'
            : `${count(total, 'file')} changed here: ${countWords(counts)}.`}
        </p>
      )}
      {isRoot && about !== '' && <p>{about}</p>}
      {isRoot && changes.relation === 'behind' && (
        <div>
          <button
            type="button"
            className="bloom-link"
            onClick={() => void open({ ref: base.sha, sha: base.sha })}
          >
            {opening === null ? 'Swap the two' : 'Swapping…'}
          </button>
          <p role="alert">{message}</p>
        </div>
      )}
      {isRoot && (!changes.isComplete || view.truncated) && (
        <p>There are more files than gitg can compare, so some changes are missing here.</p>
      )}
      {isRoot && reachCount !== null && counts.removed > 0 && (
        <p className="bloom-small">
          The blast radius excludes removed files because they are absent from the open commit.
        </p>
      )}
      {reachCount !== null && (
        <button type="button" className="bloom-link -my-3 self-start" onClick={onOpenReach}>
          Blast radius: {count(reachCount, 'other file')}
        </button>
      )}
      {isRoot && <ImportChanges view={view} graph={graph} changes={changes} />}
      {flowers.length > 0 && (
        <section aria-label="Flowers">
          <Rows
            items={flowers}
            rowOf={flowerRow}
            moreLabel={`List all ${count(flowers.length, 'flower')}`}
          />
        </section>
      )}
      {(['new', 'edited'] as const).map((change) => (
        <Section key={change} change={change} files={files[change].length}>
          <FileRows
            {...{ bloom, paint, actions }}
            files={files[change]}
            moreLabel={`List all ${NUMBER_FORMAT.format(files[change].length)}`}
          />
        </Section>
      ))}
      <Section change="moved" files={files.moved.length}>
        <Rows
          items={files.moved}
          rowOf={movedRow}
          moreLabel={`List all ${NUMBER_FORMAT.format(files.moved.length)}`}
        />
      </Section>
      <Section change="removed" files={fallen.length}>
        <Rows
          items={fallen}
          rowOf={({ path }) => ({
            key: path,
            name: path,
            color: 'var(--bloom-fallen)',
            onOpen: () => onOpenGone(path),
          })}
          moreLabel={`List all ${NUMBER_FORMAT.format(fallen.length)}`}
        />
      </Section>
      <ConnectedFlowers {...{ bloom, paint, actions, place }} />
    </>
  );
}
