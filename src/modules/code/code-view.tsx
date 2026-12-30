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
import { createFindPanel } from './lib/find-panel';
import { importLines } from './lib/import-lines';
import {
  importMarks,
  linkedLineMarks,
  type PetalTarget,
  setLinkedLine,
  setPointedFile,
} from './lib/marks';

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

/**
 * One file's text, read-only (ADR 0006): line numbers that link, search inside
 * the file, and a link on each import of another file.
 */
export default function CodeView({
  text,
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
  const events = useRef({ line, onLine, onOpenFile, onPointFile, onShown });
  useLayoutEffect(() => {
    events.current = { line, onLine, onOpenFile, onPointFile, onShown };
  });

  useLayoutEffect(() => {
    const holder = holderRef.current;
    if (holder === null) return undefined;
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
          search({ top: true, createPanel: createFindPanel }),
          keymap.of(searchKeymap),
          syntaxHighlighting(colours),
          language.of([]),
        ],
      }),
    });
    viewRef.current = view;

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
  }, [text, path, targets]);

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
  }, [line, text, path, targets]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new view has to be told again.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setPointedFile.of(pointed) });
  }, [pointed, text, path, targets]);

  useEffect(() => events.current.onShown(), []);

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

  return (
    <>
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
