import '@/styles/code.css';
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { changeMarks, showChange } from './lib/change-marks';
import { createFindPanel } from './lib/find-panel';
import { importLines } from './lib/import-lines';
import {
  importMarks,
  linkedLineMarks,
  type PetalTarget,
  setLinkedLine,
  setPointedFile,
} from './lib/marks';
import type { LineChange } from './line-changes';

const colours = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.tagName, tags.heading, tags.operatorKeyword, tags.modifier],
    color: 'var(--bloom-code-word)',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.number, tags.bool, tags.null],
    color: 'var(--bloom-code-text)',
  },
  { tag: [tags.comment, tags.meta], color: 'var(--bloom-code-note)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
]);

/** The line to show, inside the file even when a link names one that is not there. */
const lineIn = (state: EditorState, line: number): number =>
  Math.min(Math.max(1, line), state.doc.lines);

function isInSight(view: EditorView, line: number): boolean {
  const block = view.lineBlockAt(view.state.doc.line(line).from);
  const { scrollTop, clientHeight } = view.scrollDOM;
  return block.top >= scrollTop && block.bottom <= scrollTop + clientHeight;
}

/** A tall deletion can be taller than the editor, so any visible slice counts as in sight. */
function isChangeInSight(view: EditorView, change: LineChange): boolean {
  const line = lineIn(view.state, change.at);
  if (change.removed.length === 0) return isInSight(view, line);
  const pos =
    change.at > view.state.doc.lines ? view.state.doc.length : view.state.doc.line(line).from;
  const block = view.lineBlockAt(pos);
  const { scrollTop, clientHeight } = view.scrollDOM;
  return block.bottom > scrollTop && block.top < scrollTop + clientHeight;
}

/** The change after the one that was shown, or after what a person scrolled to. */
function nextChange(
  view: EditorView,
  changes: readonly LineChange[],
  shown: number | null,
): number {
  const last = shown === null ? undefined : changes[shown];
  if (shown !== null && last !== undefined && isChangeInSight(view, last)) {
    return (shown + 1) % changes.length;
  }
  const { from } = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
  const top = view.state.doc.lineAt(from).number;
  return Math.max(
    0,
    changes.findIndex(({ at }) => at > top),
  );
}

// Include the worker script download, which the diff library cannot time out.
const WORKER_DEADLINE_MS = 5000;

type Comparison = readonly LineChange[] | null | 'unavailable';

function useLineChanges(before: string | undefined, text: string, attempt: number) {
  const [result, setResult] = useState<{
    before: string;
    text: string;
    attempt: number;
    changes: Comparison;
  }>();
  useEffect(() => {
    if (before === undefined || before === text) return;
    let worker: Worker | undefined;
    let active = true;
    const deadline = window.setTimeout(() => finish('unavailable'), WORKER_DEADLINE_MS);
    function stop() {
      active = false;
      window.clearTimeout(deadline);
      worker?.terminate();
    }
    function finish(changes: Comparison) {
      if (!active || before === undefined) return;
      stop();
      setResult({ before, text, attempt, changes });
    }
    try {
      worker = new Worker(new URL('./line-changes.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<readonly LineChange[] | null>) => finish(data);
      worker.onerror = () => finish('unavailable');
      worker.onmessageerror = () => finish('unavailable');
      worker.postMessage({ before, text });
    } catch {
      finish('unavailable');
    }
    return stop;
  }, [before, text, attempt]);
  if (before === undefined || before === text) return undefined;
  return result?.before === before && result.text === text && result.attempt === attempt
    ? result.changes
    : 'pending';
}

/** How many lines are different, in words. */
function changeWords(changes: readonly LineChange[] | null): string {
  if (changes === null) return 'Too much is different to mark each line.';
  if (changes.length === 0) return 'Only its line breaks are different.';
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  const removed = changes.reduce((sum, { removed: old }) => sum + old.length, 0);
  const words = (count: number): string =>
    `${NUMBER_FORMAT.format(count)} ${count === 1 ? 'line' : 'lines'}`;
  if (removed === 0) return `${words(added)} added`;
  return added === 0
    ? `${words(removed)} removed`
    : `${words(added)} added, ${NUMBER_FORMAT.format(removed)} removed`;
}

const NUMBER_FORMAT = new Intl.NumberFormat();

/**
 * One file's text, read-only (ADR 0006): line numbers that link, search inside
 * the file, a link on each import of another file, and what is different from before.
 */
export default function CodeView({
  text,
  before,
  path,
  line,
  targets,
  pointed,
  onShown,
  onLine,
  onOpenFile,
  onPointFile,
  onCopyLink,
  children,
}: {
  readonly text: string;
  /** The text at the commit it is compared with; without it nothing is marked. */
  readonly before?: string | undefined;
  readonly path: string;
  /** The line the address names. */
  readonly line: number | undefined;
  /** The files this one imports. Expected to stay the same while the text does. */
  readonly targets: readonly PetalTarget[];
  /** The imported file somebody points at in the picture. */
  readonly pointed: number | null;
  /** The code is on the page for the first time. */
  readonly onShown: () => void;
  readonly onLine: (line: number | undefined) => void;
  readonly onOpenFile: (file: number) => void;
  /** An import has the pointer or the focus; `null` when none has. */
  readonly onPointFile: (file: number | null) => void;
  readonly onCopyLink: () => Promise<void>;
  /** The last thing in the row of actions. */
  readonly children: ReactNode;
}): ReactNode {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lineRef = useRef<HTMLInputElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const comparison = useLineChanges(before, text, attempt);
  const pending = comparison === 'pending';
  const changes = typeof comparison === 'string' ? undefined : comparison;
  const [shownChange, setShownChange] = useState<number | null>(null);
  const events = useRef({ line, onLine, onOpenFile, onPointFile, onShown });
  useLayoutEffect(() => {
    events.current = { line, onLine, onOpenFile, onPointFile, onShown };
  });

  useLayoutEffect(() => {
    const holder = holderRef.current;
    if (holder === null || pending) return undefined;
    const language = new Compartment();
    const view = new EditorView({
      parent: holder,
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorState.readOnly.of(true),
          // Not editable, so a tap never opens a phone's keyboard. The focus
          // still goes in, for the arrow keys and the search shortcut.
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': `Code of ${path}` }),
          lineNumbers({
            domEventHandlers: {
              click: (current, block) => {
                const { number } = current.state.doc.lineAt(block.from);
                const linked = events.current.line;
                events.current.onLine(linked === number ? undefined : number);
                return true;
              },
            },
          }),
          linkedLineMarks,
          importMarks(importLines(text, path, targets), {
            open: (file) => events.current.onOpenFile(file),
            point: (file) => events.current.onPointFile(file),
          }),
          // After the petals, so that the colour goes on from the sign into the line.
          changeMarks(changes ?? []),
          search({ top: true, createPanel: createFindPanel }),
          keymap.of(searchKeymap),
          syntaxHighlighting(colours),
          language.of([]),
        ],
      }),
    });
    viewRef.current = view;
    const first = changes?.[0];
    setShownChange(first === undefined || events.current.line !== undefined ? null : 0);
    if (first !== undefined && events.current.line === undefined) showChange(view, first);

    const description = LanguageDescription.matchFilename(languages, path.split('/').at(-1) ?? '');
    let gone = false;
    // Without its language the code is still readable, only in one colour.
    description?.load().then(
      (support) => {
        if (!gone) view.dispatch({ effects: language.reconfigure(support) });
      },
      () => undefined,
    );
    return () => {
      gone = true;
      view.destroy();
      viewRef.current = null;
    };
  }, [text, path, targets, changes, pending]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new view has to be told its line again.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    if (line === undefined) {
      if (lineRef.current !== null) lineRef.current.value = '';
      view.dispatch({ effects: setLinkedLine.of(undefined) });
      return;
    }
    const shown = lineIn(view.state, line);
    if (lineRef.current !== null) lineRef.current.value = String(shown);
    view.dispatch({
      effects: [
        setLinkedLine.of(shown),
        ...(isInSight(view, shown)
          ? []
          : [EditorView.scrollIntoView(view.state.doc.line(shown).from, { y: 'center' })]),
      ],
    });
  }, [line, text, path, targets, changes, pending]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new view has to be told again.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setPointedFile.of(pointed) });
  }, [pointed, text, path, targets, changes, pending]);

  useEffect(() => {
    if (!pending) events.current.onShown();
  }, [pending]);

  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  useEffect(() => {
    if (copied === null) return undefined;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);

  const lineId = useId();
  function goToLine(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const view = viewRef.current;
    if (view === null) return;
    const raw = String(new FormData(event.currentTarget).get('line') ?? '').trim();
    if (raw === '') {
      onLine(undefined);
      return;
    }
    const wanted = Number(raw);
    if (!Number.isInteger(wanted) || wanted < 1) return;
    onLine(lineIn(view.state, wanted));
  }

  if (pending) {
    return (
      <>
        <div className="code-note">
          <p role="status">Comparing lines…</p>
        </div>
        <div className="code-bar">{children}</div>
      </>
    );
  }
  return (
    <>
      {comparison === 'unavailable' && (
        <div className="code-changes">
          <p role="alert">
            The changes could not be marked.{' '}
            <button
              type="button"
              className="bloom-inline"
              onClick={() => setAttempt((count) => count + 1)}
            >
              Try again
            </button>
          </p>
        </div>
      )}
      {changes !== undefined && (
        <div className="code-changes">
          <p>{changeWords(changes)}</p>
          {changes !== null && changes.length > 0 && (
            <>
              <p role="status" className="bloom-small">
                {shownChange === null ? (
                  `${NUMBER_FORMAT.format(changes.length)} ${changes.length === 1 ? 'change' : 'changes'}`
                ) : (
                  <>
                    <span className="code-extra">Change </span>
                    {NUMBER_FORMAT.format(shownChange + 1)} of{' '}
                    {NUMBER_FORMAT.format(changes.length)}
                  </>
                )}
              </p>
              <button
                type="button"
                className="bloom-link"
                onClick={() => {
                  const view = viewRef.current;
                  if (view === null) return;
                  const next = nextChange(view, changes, shownChange);
                  const change = changes[next];
                  if (change === undefined) return;
                  setShownChange(next);
                  showChange(view, change);
                }}
              >
                {changes.length === 1 ? 'Show' : 'Next'}
                <span className="code-extra">&nbsp;change</span>
              </button>
            </>
          )}
        </div>
      )}
      <div ref={holderRef} translate="no" className="code-holder" />
      <div className="code-bar">
        <button
          type="button"
          aria-label="Find in file"
          className="bloom-link"
          onClick={() => {
            if (viewRef.current !== null) openSearchPanel(viewRef.current);
          }}
        >
          Find
        </button>
        <form onSubmit={goToLine} className="code-line-form">
          <label htmlFor={lineId}>Line</label>
          <input
            ref={lineRef}
            className="code-line-input"
            id={lineId}
            name="line"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
          />
        </form>
        <button
          type="button"
          className="bloom-link"
          onClick={() => {
            onCopyLink().then(
              () => setCopied('yes'),
              () => setCopied('no'),
            );
          }}
        >
          {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Not copied' : 'Copy link'}
        </button>
        <span role="status" className="sr-only">
          {copied === 'yes' ? 'Link copied' : copied === 'no' ? 'The link was not copied' : ''}
        </span>
        {children}
      </div>
    </>
  );
}
