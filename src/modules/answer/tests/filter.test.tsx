import { describe, expect, it } from 'bun:test';
import { Renderer } from '@openuidev/react-lang';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AnalysisDependency, AnalysisView } from '@/api/contracts';
import {
  AnswerFactsProvider,
  answerLibrary,
  checkAnswer,
  filterOptions,
  matchFilterOption,
  programForKind,
  QUESTION_KINDS,
} from '@/modules/answer';
import { analysis, GRAPH_FIXTURE } from './fixtures';
import { GARDEN, rowsOf } from './garden-fixture';

/**
 * `FilterBy` reads its choices from the stored analysis and narrows the table
 * that shares its `$variable`. The click itself is proven in
 * `e2e/bloom-ask.e2e.ts`, because the renderer fills `$variable`s after mount;
 * these tests render the first paint.
 */

function dependency(name: string, kind: AnalysisDependency['kind']): AnalysisDependency {
  return { ecosystem: 'npm', name, kind, manifestPath: 'package.json', packageRootPath: '' };
}

const VIEW = analysis({
  dependencies: [dependency('react', 'prod'), dependency('vite', 'dev')],
});

function render(program: string, view: AnalysisView = VIEW): string {
  return renderToStaticMarkup(
    <AnswerFactsProvider view={view} graph={GRAPH_FIXTURE} garden={GARDEN} ask={() => undefined}>
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>,
  );
}

function filtered(start = ''): string {
  return `root = Stack([pick, rows])\n$kind = "${start}"\npick = FilterBy("dependency-kind", $kind)\nrows = DependencyTable(null, $kind)`;
}

describe('FilterBy', () => {
  it('offers the kinds the analysis holds and starts with every row', () => {
    const html = render(filtered());

    expect(html).toContain('Dependency kind');
    expect(html).toMatch(/aria-pressed="true"[^>]*>All</);
    expect(html).toContain('>Production<');
    expect(html).toContain('>Development<');
    expect(html).not.toContain('>Peer<');
    expect(html).toContain('react');
    expect(html).toContain('vite');
  });

  it('is left out when there is nothing to choose between', () => {
    const view = analysis({ dependencies: [dependency('react', 'prod')] });

    expect(render(filtered(), view)).not.toContain('Dependency kind');
  });

  it('is left out when no table shares its variable', () => {
    const html = render(
      'root = Stack([pick, rows])\npick = FilterBy("dependency-kind", "dev")\nrows = DependencyTable()',
    );

    expect(html).not.toContain('Dependency kind');
    expect(html).toContain('react');
  });

  it('matches a starting value in any letter case and treats an unknown one as all', () => {
    const options = filterOptions('dependency-kind', VIEW, null);

    expect(matchFilterOption(options, 'Dev')).toBe('dev');
    expect(matchFilterOption(options, 'development-only')).toBe('');
    expect(matchFilterOption(options, undefined)).toBe('');
  });

  it('shows every hub file when a file-class filter is set to all', () => {
    const program = (value: string): string => `root = Stack([t])\nt = HubFilesTable("${value}")`;

    expect(rowsOf(render(program('')))[0]).toBe('a.ts | src/a.ts | 2 imports');
    expect(render(program('no-such-class'))).toContain('No files match this filter.');
  });

  it('asks for a file class instead of reporting a missing node', () => {
    const html = render('root = Stack([f])\nf = FocusGraph("fileClass")');

    expect(html).toContain('Choose a file class to light it up.');
  });
});

describe('checkAnswer', () => {
  it('accepts every program gitg writes itself', () => {
    for (const kind of QUESTION_KINDS) {
      const check = checkAnswer(programForKind(kind, 'src/a.ts'));
      expect({ kind, ...check }).toMatchObject({ kind, usable: true, complete: true });
    }
  });

  it('calls a program usable but not complete when one part was dropped', () => {
    const check = checkAnswer('root = Stack([a, b])\na = Stat("files")\nb = Stat("stars")');

    expect(check.usable).toBe(true);
    expect(check.complete).toBe(false);
  });

  it('refuses a filter with nothing under it', () => {
    const check = checkAnswer(
      'root = Stack([pick])\n$kind = ""\npick = FilterBy("dependency-kind", $kind)',
    );

    expect(check.usable).toBe(false);
  });
});
