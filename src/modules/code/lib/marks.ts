import {
  type EditorState,
  type Extension,
  RangeSet,
  StateEffect,
  StateField,
} from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, gutter, gutterLineClass } from '@codemirror/view';
import type { ImportLine, ImportTarget } from './import-lines';

/** Marks one line, or none, as the line the address names. */
export const setLinkedLine = StateEffect.define<number | undefined>();
/** Marks the lines that import this file, for a petal somebody points at. */
export const setPointedFile = StateEffect.define<number | null>();

class LineClass extends GutterMarker {
  constructor(override readonly elementClass: string) {
    super();
  }
}
const linkedNumber = new LineClass('code-linked');

const linkedLine = StateField.define<number | undefined>({
  create: () => undefined,
  update: (line, transaction) => {
    let next = line;
    for (const effect of transaction.effects) if (effect.is(setLinkedLine)) next = effect.value;
    return next;
  },
});

export const linkedLineMarks: Extension = [
  linkedLine,
  EditorView.decorations.compute([linkedLine], (state) => {
    const line = state.field(linkedLine);
    if (line === undefined || line < 1 || line > state.doc.lines) return Decoration.none;
    return Decoration.set(
      Decoration.line({ class: 'code-linked' }).range(state.doc.line(line).from),
    );
  }),
  gutterLineClass.compute([linkedLine], (state) => {
    const line = state.field(linkedLine);
    return line === undefined || line < 1 || line > state.doc.lines
      ? RangeSet.empty
      : RangeSet.of(linkedNumber.range(state.doc.line(line).from));
  }),
];

const pointedFile = StateField.define<number | null>({
  create: () => null,
  update: (file, transaction) => {
    let next = file;
    for (const effect of transaction.effects) if (effect.is(setPointedFile)) next = effect.value;
    return next;
  },
});

/** An imported file, in the colours its petal has by day and by night. */
export interface PetalTarget extends ImportTarget {
  readonly href: string;
  readonly day: string;
  readonly night: string;
}

class PetalMarker extends GutterMarker {
  constructor(readonly target: PetalTarget) {
    super();
  }
  override eq(other: PetalMarker): boolean {
    return other.target === this.target;
  }
  override toDOM(): HTMLElement {
    const petal = document.createElement('span');
    petal.className = 'code-petal';
    petal.dataset.file = String(this.target.id);
    petal.title = this.target.path;
    petal.style.setProperty('--day', this.target.day);
    petal.style.setProperty('--night', this.target.night);
    return petal;
  }
}

const fileOf = (target: EventTarget | null): number | null => {
  const holder = target instanceof Element ? target.closest<HTMLElement>('[data-file]') : null;
  return holder === null ? null : Number(holder.dataset.file);
};

/**
 * Makes each import a link to the file it names, with that file's petal next to
 * the line number. The gutter is hidden from assistive technology, so only the
 * link in the text can be reached with a keyboard.
 */
export function importMarks(
  lines: ReadonlyMap<number, ImportLine<PetalTarget>>,
  events: {
    readonly open: (file: number) => void;
    readonly point: (file: number | null) => void;
  },
): Extension {
  const linesIn = (state: EditorState) =>
    [...lines].filter(([line]) => line >= 1 && line <= state.doc.lines);
  if (lines.size === 0) return [];
  const open = (event: MouseEvent): boolean => {
    const file = fileOf(event.target);
    // A new tab or window is the browser's work.
    if (file === null || event.metaKey || event.ctrlKey || event.shiftKey) return false;
    event.preventDefault();
    events.open(file);
    return true;
  };
  const point = (event: Event): boolean => {
    events.point(fileOf(event.target));
    return false;
  };
  const leave = (): boolean => {
    events.point(null);
    return false;
  };
  return [
    pointedFile,
    EditorView.decorations.compute([], (state) =>
      Decoration.set(
        linesIn(state).map(([line, { target, from, to }]) => {
          const start = state.doc.line(line).from;
          return Decoration.mark({
            tagName: 'a',
            class: 'code-link',
            attributes: { href: target.href, title: target.path, 'data-file': String(target.id) },
          }).range(start + from, start + to);
        }),
      ),
    ),
    EditorView.decorations.compute([pointedFile], (state) => {
      const file = state.field(pointedFile);
      return Decoration.set(
        linesIn(state)
          .filter(([, { target }]) => target.id === file)
          .map(([line]) =>
            Decoration.line({ class: 'code-pointed' }).range(state.doc.line(line).from),
          ),
      );
    }),
    gutter({
      class: 'code-petals',
      markers: (view) =>
        RangeSet.of(
          linesIn(view.state).map(([line, { target }]) =>
            new PetalMarker(target).range(view.state.doc.line(line).from),
          ),
        ),
      domEventHandlers: {
        click: (_view, _line, event) => open(event as MouseEvent),
        mouseover: (_view, _line, event) => point(event),
        mouseout: leave,
      },
    }),
    EditorView.domEventHandlers({
      click: open,
      mouseover: point,
      mouseout: leave,
      focusin: point,
      focusout: leave,
    }),
  ];
}
