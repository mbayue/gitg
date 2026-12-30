import { type Extension, type Range, RangeSet, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutterLineClass,
  WidgetType,
} from '@codemirror/view';
import type { ImportTarget } from './import-lines';

/** Marks one line, or none, as the line the address names. */
export const setLinkedLine = StateEffect.define<number | undefined>();

const linkedMarker = new (class extends GutterMarker {
  override elementClass = 'code-linked-number';
})();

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
      : RangeSet.of(linkedMarker.range(state.doc.line(line).from));
  }),
];

class ImportButton extends WidgetType {
  constructor(
    readonly target: ImportTarget,
    readonly open: (file: number) => void,
  ) {
    super();
  }
  override eq(other: ImportButton): boolean {
    return other.target.id === this.target.id;
  }
  override toDOM(): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-go';
    button.translate = false;
    button.title = this.target.path;
    const name = document.createElement('span');
    name.className = 'code-go-name';
    name.textContent = ` to ${this.target.path.split('/').at(-1)}`;
    button.setAttribute('aria-label', `Go${name.textContent}`);
    button.append('Go', name);
    button.addEventListener('click', () => this.open(this.target.id));
    return button;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** A button after each line that imports a file of this `Repository`. */
export function importButtons(
  lines: ReadonlyMap<number, ImportTarget>,
  open: (file: number) => void,
): Extension {
  return EditorView.decorations.compute([], (state): DecorationSet => {
    const buttons: Range<Decoration>[] = [];
    for (const [line, target] of lines) {
      if (line < 1 || line > state.doc.lines) continue;
      buttons.push(
        Decoration.widget({ widget: new ImportButton(target, open), side: 1 }).range(
          state.doc.line(line).to,
        ),
      );
    }
    return Decoration.set(buttons, true);
  });
}
