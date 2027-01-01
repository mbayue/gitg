import { describe, expect, it } from 'bun:test';
import { Renderer } from '@openuidev/react-lang';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AnalysisView } from '@/api/contracts';
import { AnswerFactsProvider, answerLibrary, formatDiagnosticTitle } from '@/modules/answer';
import { analysisView } from './fixtures';
import { GARDEN, rowsOf } from './garden-fixture';

/**
 * Golden programs for the chart and diagnostics components, rendered through
 * the same `Renderer` the browser uses against fixture analyses. What is
 * asserted is what a person sees: labels, totals, empty states and the
 * truncation notes, never component internals.
 */

function render(program: string, view: AnalysisView): string {
  return renderToStaticMarkup(<Program program={program} view={view} />);
}

function Program({
  program,
  view,
}: {
  readonly program: string;
  readonly view: AnalysisView;
}): ReactElement {
  return (
    <AnswerFactsProvider view={view} garden={GARDEN} ask={() => undefined}>
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>
  );
}

const BREAKDOWN_ECOSYSTEM =
  'root = Stack([title, chart])\ntitle = Heading("Dependency mix")\nchart = DependencyBreakdown("ecosystem")';

const BREAKDOWN_KIND =
  'root = Stack([title, chart])\ntitle = Heading("Dependency mix")\nchart = DependencyBreakdown("kind")';

const DIAGNOSTIC_PROGRAM =
  'root = Stack([title, groups])\ntitle = Heading("What went wrong")\ngroups = DiagnosticGroups()';

describe('DependencyBreakdown golden programs', () => {
  it('shows every ecosystem with its count, share and total', () => {
    const html = render(BREAKDOWN_ECOSYSTEM, analysisView());

    expect(html).toContain('Dependencies by ecosystem');
    expect(html).toContain('6 declared dependencies');
    // Largest first, read from the stored dependencies.
    expect(rowsOf(html)).toEqual(['npm | 4, 67%', 'cargo | 1, 17%', 'pypi | 1, 17%']);
    // The bar under a row has the same share as its words.
    expect(html.match(/data-share="(\d+)"/g)).toEqual([
      'data-share="67"',
      'data-share="17"',
      'data-share="17"',
    ]);
  });

  it('groups by kind when the question asks for the kind mix', () => {
    const html = render(BREAKDOWN_KIND, analysisView());

    expect(html).toContain('Dependencies by dependency kind');
    // Four prod and two dev dependencies, each tied to its own row.
    expect(rowsOf(html)).toEqual(['Production | 4, 67%', 'Development | 2, 33%']);
  });

  it('says so when the analysis has no dependencies', () => {
    const html = render(BREAKDOWN_ECOSYSTEM, analysisView({ dependencies: [] }));

    expect(html).toContain('No dependencies were recorded in this analysis.');
  });

  it('says so when the analysis has no dependency list at all', () => {
    const html = render(BREAKDOWN_ECOSYSTEM, analysisView({ dependencies: null }));

    expect(html).toContain('This analysis does not include a dependency list.');
  });

  it('notes when the analysis itself was capped', () => {
    const html = render(BREAKDOWN_ECOSYSTEM, analysisView({ truncated: true }));

    expect(html).toContain('some analysis limits were reached');
  });

  it('drops an invalid grouping without breaking the rest of the answer', () => {
    const html = render(
      'root = Stack([title, chart])\ntitle = Heading("Dependency mix")\nchart = DependencyBreakdown("stars")',
      analysisView(),
    );

    expect(html).toContain('Dependency mix');
    expect(html).not.toContain('Dependencies by');
  });
});

describe('DiagnosticGroups golden programs', () => {
  it('groups diagnostics by code, largest first, with example paths', () => {
    const html = render(DIAGNOSTIC_PROGRAM, analysisView());

    expect(html).toContain('</strong>, 3 times');
    expect(html).toContain('</strong>, 2 times');
    expect(html).toContain('</strong>, 1 time<');
    expect(html.indexOf('source_parse_partial')).toBeLessThan(html.indexOf('graph_nodes_capped'));
    expect(html.indexOf('graph_nodes_capped')).toBeLessThan(
      html.indexOf('diagnostic_limit_reached'),
    );
    expect(html).toContain('src/a.ts');
    expect(html).toContain('graph/nodes.json');
  });

  it('drops example paths when the model turns them off', () => {
    const html = render(
      'root = Stack([groups])\ngroups = DiagnosticGroups(undefined, undefined, false)',
      analysisView(),
    );

    expect(html).toContain('source_parse_partial');
    expect(html).not.toContain('src/a.ts');
  });

  it('filters to one code', () => {
    const html = render(
      'root = Stack([groups])\ngroups = DiagnosticGroups("source_parse_partial")',
      analysisView(),
    );

    expect(html).toContain('source_parse_partial');
    expect(html).not.toContain('graph_nodes_capped');
  });

  it('limits the groups shown and says how many more there are', () => {
    const html = render(
      'root = Stack([groups])\ngroups = DiagnosticGroups(undefined, 2)',
      analysisView(),
    );

    expect(html).toContain('source_parse_partial');
    expect(html).toContain('graph_nodes_capped');
    expect(html).not.toContain('diagnostic_limit_reached');
    expect(html).toContain('Showing the 2 most frequent of 3 codes.');
  });

  it('says so when there are no diagnostics', () => {
    const html = render(DIAGNOSTIC_PROGRAM, analysisView({ diagnostics: [] }));

    expect(html).toContain('No diagnostics were reported for this analysis.');
  });

  it('says so when the analysis has no diagnostics list at all', () => {
    const html = render(DIAGNOSTIC_PROGRAM, analysisView({ diagnostics: null }));

    expect(html).toContain('This analysis does not include diagnostics.');
  });

  it('says so when the requested code has no diagnostics', () => {
    const html = render(
      'root = Stack([groups])\ngroups = DiagnosticGroups("nothing_like_this")',
      analysisView(),
    );

    expect(html).toContain('No diagnostics with the code');
    expect(html).toContain('nothing_like_this');
  });

  it('notes when the analysis itself was capped', () => {
    const html = render(DIAGNOSTIC_PROGRAM, analysisView({ truncated: true }));

    expect(html).toContain('some analysis limits were reached');
  });
});

describe('formatDiagnosticTitle', () => {
  it('formats known diagnostic codes consistently with limit wording and falls back cleanly', () => {
    expect(formatDiagnosticTitle('graph_nodes_capped')).toBe('Graph node limit reached');
    expect(formatDiagnosticTitle('graph_edges_capped')).toBe('Graph edge limit reached');
    expect(formatDiagnosticTitle('paths_capped')).toBe('Path alias limit reached');
    expect(formatDiagnosticTitle('dependencies_capped')).toBe('Dependency limit reached');
    expect(formatDiagnosticTitle('name_too_long')).toBe('Name too long');
    expect(formatDiagnosticTitle('specifier_too_long')).toBe('Import reference too long');
    expect(formatDiagnosticTitle('something_unexpected')).toBe('Something unexpected');
  });
});
