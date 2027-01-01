import { describe, expect, it } from 'bun:test';
import { createParser, Renderer } from '@openuidev/react-lang';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AnswerFactsProvider, answerLibrary } from '@/modules/answer';
import { analysisView } from './fixtures';
import { GARDEN } from './garden-fixture';

/**
 * Golden programs for the structural components. The schema rejects a digit
 * or an over-long label, and the browser drops that one piece while the rest
 * of the answer still renders.
 */

const VIEW = analysisView();

function render(program: string): string {
  return renderToStaticMarkup(<Program program={program} />);
}

function Program({ program }: { readonly program: string }): ReactElement {
  return (
    <AnswerFactsProvider view={VIEW} garden={GARDEN} ask={() => undefined}>
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>
  );
}

function parseErrors(program: string): number {
  const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');
  return parser.parse(program).meta.errors.length;
}

function goldenSchema(component: 'Heading' | 'Note'): {
  readonly pattern?: string;
  readonly maxLength?: number;
} {
  const def = answerLibrary.toJSONSchema().$defs?.[component] as
    | { properties?: { text?: { pattern?: string; maxLength?: number } } }
    | undefined;
  return def?.properties?.text ?? {};
}

describe('Heading and Note label rule', () => {
  it('rejects digits and over-long text in the schema', () => {
    for (const component of ['Heading', 'Note'] as const) {
      expect(goldenSchema(component).pattern).toBe('^[^0-9]*$');
    }
    expect(goldenSchema('Heading').maxLength).toBe(120);
    expect(goldenSchema('Note').maxLength).toBe(240);
  });

  it('drops a Heading with digits and keeps the rest of the answer', () => {
    const html = render(
      'root = Stack([h, n])\nh = Heading("2 files")\nn = Note("This analysis cannot say that yet")',
    );

    expect(html).toContain('This analysis cannot say that yet');
    expect(html).not.toContain('2 files');
  });

  it('drops a Note with digits and keeps the rest of the answer', () => {
    const html = render(
      'root = Stack([h, n])\nh = Heading("Diagnostics")\nn = Note("Only 3 files parsed")',
    );

    expect(html).toContain('Diagnostics');
    expect(html).not.toContain('Only 3 files parsed');
  });

  it('drops a label longer than the limit and keeps the rest of the answer', () => {
    const long = 'x'.repeat(241);
    const html = render(`root = Stack([h, n])\nh = Heading("A title")\nn = Note("${long}")`);

    expect(html).toContain('A title');
    expect(html).not.toContain('xxxxxxxxxx');
  });

  it('leaves out a Heading under a question that gitg worded itself', () => {
    const html = renderToStaticMarkup(
      <AnswerFactsProvider view={VIEW} garden={{ ...GARDEN, isTitled: true }} ask={() => undefined}>
        <Renderer
          response={'root = Stack([h, n])\nh = Heading("Diagnostics")\nn = Note("All clear")'}
          library={answerLibrary}
        />
      </AnswerFactsProvider>,
    );

    expect(html).toContain('All clear');
    expect(html).not.toContain('Diagnostics');
  });

  it('parses a valid label without errors', () => {
    expect(parseErrors('root = Stack([h])\nh = Heading("Dependency mix")')).toBe(0);
  });
});
