import { type Extension, type Range, RangeSet, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutter,
  gutterLineClass,
  ViewPlugin,
} from '@codemirror/view';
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
  readonly colors: () => { readonly day: string; readonly night: string } | undefined;
}

class PetalMarker extends GutterMarker {
  constructor(readonly target: PetalTarget) {
    super();
  }
  override eq(other: PetalMarker): boolean {
    return other.target === this.target;
  }
  override toDOM(): HTMLElement {
    const petal = document.createElement('a');
    petal.className = 'code-petal';
    petal.href = this.target.href;
    petal.tabIndex = -1;
    petal.dataset.file = String(this.target.id);
    petal.title = this.target.path;
    const colors = this.target.colors();
    if (colors !== undefined) {
      petal.style.setProperty('--day', colors.day);
      petal.style.setProperty('--night', colors.night);
    }
    return petal;
  }
}

const fileOf = (target: EventTarget | null): number | null => {
  const holder = target instanceof Element ? target.closest<HTMLElement>('[data-file]') : null;
  return holder === null ? null : Number(holder.dataset.file);
};

/** Touch hit testing can target the gutter cell instead of its marker. */
function fileInGutter(target: EventTarget | null): number | null {
  const marker =
    target instanceof Element
      ? target.closest('.cm-gutterElement')?.querySelector('.code-petal')
      : null;
  return fileOf(marker ?? null);
}

const TAP_SLOP = 8;

/** A browser can retarget a corner tap to a neighboring gutter or code line. */
function gutterTaps(open: (file: number) => void): Extension {
  return ViewPlugin.define((view) => {
    const listeners = new AbortController();
    const capture = { capture: true, signal: listeners.signal };
    let start: { touch: Touch; file: number } | null = null;
    const fileAt = (touch: Touch): number | null => {
      const hit = view.dom.ownerDocument.elementFromPoint(touch.clientX, touch.clientY);
      const marker = hit?.closest('.code-petal');
      return marker && view.dom.contains(marker) ? fileOf(marker) : null;
    };
    const withinTap = (touch: Touch, origin: Touch): boolean =>
      touch.identifier === origin.identifier &&
      Math.hypot(touch.clientX - origin.clientX, touch.clientY - origin.clientY) <= TAP_SLOP;
    view.dom.addEventListener(
      'touchstart',
      (event) => {
        start = null;
        if (event.touches.length !== 1) return;
        const touch = event.touches.item(0);
        if (touch === null) return;
        const file = fileAt(touch);
        if (file !== null) start = { touch, file };
      },
      { ...capture, passive: true },
    );
    view.dom.addEventListener(
      'touchmove',
      (event) => {
        const touch = event.touches.item(0);
        if (start && (touch === null || !withinTap(touch, start.touch))) start = null;
      },
      { ...capture, passive: true },
    );
    view.dom.addEventListener(
      'touchcancel',
      () => {
        start = null;
      },
      capture,
    );
    view.dom.addEventListener(
      'touchend',
      (event) => {
        const tap = start;
        start = null;
        const touch = event.changedTouches.item(0);
        if (
          tap === null ||
          touch === null ||
          !event.cancelable ||
          !withinTap(touch, tap.touch) ||
          fileAt(touch) !== tap.file
        )
          return;
        // Consume the tap before the browser synthesizes a click at its adjusted point.
        event.preventDefault();
        open(tap.file);
      },
      { ...capture, passive: false },
    );
    return { destroy: () => listeners.abort() };
  });
}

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
  if (lines.size === 0) return [];
  const marks = StateField.define({
    create(state) {
      const links: Range<Decoration>[] = [];
      const petals: Range<GutterMarker>[] = [];
      const byFile = new Map<number, Range<Decoration>[]>();
      const pointedLine = Decoration.line({ class: 'code-pointed' });
      for (const [line, { target, from, to }] of lines) {
        if (line < 1 || line > state.doc.lines) continue;
        const { from: start, length } = state.doc.line(line);
        if (from < 0 || from >= to || to > length) continue;
        links.push(
          Decoration.mark({
            tagName: 'a',
            class: 'code-link',
            attributes: { href: target.href, title: target.path, 'data-file': String(target.id) },
          }).range(start + from, start + to),
        );
        petals.push(new PetalMarker(target).range(start));
        const highlights = byFile.get(target.id);
        if (highlights === undefined) byFile.set(target.id, [pointedLine.range(start)]);
        else highlights.push(pointedLine.range(start));
      }
      const highlights = new Map<number, DecorationSet>();
      for (const [file, ranges] of byFile) highlights.set(file, Decoration.set(ranges));
      return { links: Decoration.set(links), petals: RangeSet.of(petals), highlights };
    },
    // The editor is read-only and is recreated when the file text changes.
    update: (current) => current,
  });
  const open = (event: MouseEvent, file = fileOf(event.target)): boolean => {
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
    marks,
    gutterTaps(events.open),
    EditorView.decorations.from(marks, (value) => value.links),
    EditorView.decorations.compute([pointedFile, marks], (state) => {
      const file = state.field(pointedFile);
      return file === null
        ? Decoration.none
        : (state.field(marks).highlights.get(file) ?? Decoration.none);
    }),
    gutter({
      class: 'code-petals',
      markers: (view) => view.state.field(marks).petals,
      domEventHandlers: {
        click: (_view, _line, event) => open(event as MouseEvent, fileInGutter(event.target)),
        mouseover: (_view, _line, event) => point(event),
        mouseout: leave,
      },
    }),
    EditorView.domEventHandlers({
      click: (event) => open(event),
      mouseover: point,
      mouseout: leave,
      focusin: point,
      focusout: leave,
    }),
  ];
}
