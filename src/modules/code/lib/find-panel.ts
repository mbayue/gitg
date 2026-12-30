import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search';
import { EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView, type Panel, runScopeHandlers } from '@codemirror/view';

/** Counting stops here, so one common letter in a large file stays quick. */
const MAX_COUNTED = 1000;
const NUMBER_FORMAT = new Intl.NumberFormat();

interface Matches {
  readonly count: number;
  /** Which match is selected, from 1; 0 when none is. */
  readonly current: number;
}

function countMatches(state: EditorState, query: SearchQuery): Matches {
  if (!query.valid) return { count: 0, current: 0 };
  const { from, to } = state.selection.main;
  let count = 0;
  let current = 0;
  const cursor = query.getCursor(state);
  for (let next = cursor.next(); !next.done && count < MAX_COUNTED; next = cursor.next()) {
    count += 1;
    if (next.value.from === from && next.value.to === to) current = count;
  }
  return { count, current };
}

function matchText({ count, current }: Matches, query: SearchQuery): string {
  if (!query.valid) return '';
  if (count === 0) return 'No match';
  const all =
    count === MAX_COUNTED ? `${NUMBER_FORMAT.format(MAX_COUNTED)}+` : NUMBER_FORMAT.format(count);
  return current === 0 ? all : `${NUMBER_FORMAT.format(current)} of ${all}`;
}

/** Moves to the first match at or after the place the search started from. */
function showFirst(view: EditorView, query: SearchQuery, start: number): void {
  if (!query.valid) return;
  let match = query.getCursor(view.state, start).next();
  if (match.done) match = query.getCursor(view.state).next();
  if (match.done) return;
  const { from, to } = match.value;
  view.dispatch({
    selection: EditorSelection.single(from, to),
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
}

/** The search row above the code: a field, how many matches, and three buttons. */
export function createFindPanel(view: EditorView): Panel {
  const start = view.state.selection.main.from;
  const field = document.createElement('input');
  field.type = 'text';
  field.name = 'find-in-file';
  field.placeholder = 'Find in this file…';
  field.autocomplete = 'off';
  field.autocapitalize = 'none';
  field.spellcheck = false;
  field.enterKeyHint = 'search';
  field.setAttribute('aria-label', 'Find in this file');
  // CodeMirror puts the focus on the field that carries this.
  field.setAttribute('main-field', 'true');
  field.value = getSearchQuery(view.state).search;

  const status = document.createElement('span');
  status.className = 'code-find-count';
  status.setAttribute('role', 'status');

  const button = (label: string, sign: string, onClick: () => void): HTMLButtonElement => {
    const element = document.createElement('button');
    element.type = 'button';
    element.title = label;
    element.setAttribute('aria-label', label);
    element.textContent = sign;
    element.addEventListener('click', onClick);
    return element;
  };

  const dom = document.createElement('div');
  dom.className = 'code-find';
  dom.append(
    field,
    status,
    button('Previous match', '↑', () => findPrevious(view)),
    button('Next match', '↓', () => findNext(view)),
    button('Close search', '×', () => {
      closeSearchPanel(view);
      view.focus();
    }),
  );

  const report = (state: EditorState): void => {
    const query = getSearchQuery(state);
    status.textContent = matchText(countMatches(state, query), query);
  };
  field.addEventListener('input', () => {
    const query = new SearchQuery({ search: field.value, literal: true });
    view.dispatch({ effects: setSearchQuery.of(query) });
    showFirst(view, query, start);
  });
  dom.addEventListener('keydown', (event) => {
    if (runScopeHandlers(view, event, 'search-panel')) event.preventDefault();
    else if (event.key === 'Enter' && event.target === field) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(view);
    }
  });
  report(view.state);

  return {
    dom,
    top: true,
    mount: () => field.select(),
    update: ({ state, selectionSet, transactions }) => {
      const query = getSearchQuery(state);
      const changed = transactions.some((transaction) =>
        transaction.effects.some((effect) => effect.is(setSearchQuery)),
      );
      if (changed && query.search !== field.value) field.value = query.search;
      if (changed || selectionSet) report(state);
    },
  };
}
