import {
  type EditorState,
  type Extension,
  type Range,
  RangeSet,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutter,
  WidgetType,
} from '@codemirror/view';
import type { LineChange } from '../line-changes';

const NUMBER_FORMAT = new Intl.NumberFormat();
const lines = (count: number, kind: string): string =>
  `${NUMBER_FORMAT.format(count)} ${kind} ${count === 1 ? 'line' : 'lines'}`;

/** Only said to a screen reader; everybody else sees the signs beside the lines. */
function spoken(text: string): HTMLElement {
  const words = document.createElement('span');
  words.className = 'sr-only';
  words.textContent = text;
  return words;
}

/** The old lines, where they were. They are not in the file, so they have no number. */
class OldLines extends WidgetType {
  constructor(readonly removed: readonly string[]) {
    super();
  }
  override eq(other: OldLines): boolean {
    return other.removed === this.removed;
  }
  override get estimatedHeight(): number {
    return this.removed.length * 22;
  }
  override toDOM(): HTMLElement {
    const block = document.createElement('div');
    block.className = 'code-old';
    const text = document.createElement('del');
    // Preserve the line box of a final blank row, including a lone deleted newline.
    text.textContent = this.removed.join('\n') + (this.removed.at(-1) === '' ? '\u200b' : '');
    block.append(spoken(`${lines(this.removed.length, 'old')}: `), text);
    return block;
  }
}

class NewLines extends WidgetType {
  constructor(readonly added: number) {
    super();
  }
  override eq(other: NewLines): boolean {
    return other.added === this.added;
  }
  override toDOM(): HTMLElement {
    return spoken(`${lines(this.added, 'new')}: `);
  }
}

class Sign extends GutterMarker {
  constructor(
    readonly text: string,
    override readonly elementClass: string,
  ) {
    super();
  }
  override eq(other: Sign): boolean {
    return other.text === this.text;
  }
  override toDOM(): Text {
    return document.createTextNode(this.text);
  }
}
const plus = new Sign('+', 'code-new');

/** Where an old line at the very end was, is after the last line. */
const startOf = (state: EditorState, line: number): number =>
  line > state.doc.lines ? state.doc.length : state.doc.line(line).from;

/**
 * Marks what is different from another commit: a sign and a colour on each new line, and the
 * old lines above them. The text stays that of the file, so its line numbers stay true.
 */
export function changeMarks(changes: readonly LineChange[]): Extension {
  if (changes.length === 0) return [];
  const marks = StateField.define<{ text: DecorationSet; signs: RangeSet<GutterMarker> }>({
    create(state) {
      const text: Range<Decoration>[] = [];
      const signs: Range<GutterMarker>[] = [];
      const newLine = Decoration.line({ class: 'code-new' });
      for (const { at, added, removed } of changes) {
        const isAfter = at > state.doc.lines;
        const start = startOf(state, at);
        if (removed.length > 0) {
          const widget = new OldLines(removed);
          text.push(
            Decoration.widget({ widget, block: true, side: isAfter ? 1 : -1 }).range(start),
          );
        }
        if (added > 0 && !isAfter) {
          text.push(Decoration.widget({ widget: new NewLines(added), side: -1 }).range(start));
        }
        for (let line = at; line < at + added && line <= state.doc.lines; line += 1) {
          const { from } = state.doc.line(line);
          text.push(newLine.range(from));
          signs.push(plus.range(from));
        }
      }
      return { text: Decoration.set(text, true), signs: RangeSet.of(signs) };
    },
    // The editor is read-only and is made again when the text or its changes are others.
    update: (current) => current,
  });
  return [
    marks,
    EditorView.decorations.from(marks, ({ text }) => text),
    gutter({
      class: 'code-signs',
      markers: (view) => view.state.field(marks).signs,
      widgetMarker: (_view, widget) =>
        widget instanceof OldLines
          ? new Sign(widget.removed.map(() => '−').join('\n'), 'code-old')
          : null,
    }),
  ];
}

/** Brings a change into sight, with the lines before it, so the old lines are in sight too. */
export function showChange(view: EditorView, { at, removed }: LineChange): void {
  const before = Math.min(Math.max(1, at - 2), view.state.doc.lines);
  // Nothing is before the first line but the old ones.
  const yMargin = at === 1 ? (removed.length + 1) * view.defaultLineHeight : 0;
  view.dispatch({
    effects: EditorView.scrollIntoView(view.state.doc.line(before).from, { y: 'start', yMargin }),
  });
}
