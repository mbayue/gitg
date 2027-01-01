import { describe, expect, it } from 'bun:test';
import { createParser, Renderer } from '@openuidev/react-lang';
import { answerLibrarySpec } from '@shared/answer-library.spec';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AnalysisView } from '@/api/contracts';
import {
  AnswerFactsProvider,
  answerLibrary,
  answerPromptOptions,
  limitRows,
  statValue,
} from '@/modules/answer';
import { GARDEN } from './garden-fixture';

const VIEW: AnalysisView = {
  id: '11111111-2222-4333-8444-555555555555',
  repository: { owner: 'mock', repo: 'gitg', fullName: 'mock/gitg' },
  commitSha: 'b1a2c3d4e5f60718293a4b5c6d7e8f9012345678',
  ref: 'main',
  status: 'completed',
  stage: 'analysis.completed',
  progress: 100,
  errorCode: null,
  truncated: false,
  counts: { files: 28, folders: 20, nodes: 49, edges: 57 },
  packages: [
    {
      ecosystem: 'npm',
      manager: 'pnpm',
      name: 'gitg-mock',
      rootPath: '',
      manifestPath: 'package.json',
    },
  ],
  dependencies: [
    {
      ecosystem: 'npm',
      name: 'react-dom',
      kind: 'prod',
      manifestPath: 'package.json',
      packageRootPath: '',
    },
  ],
  diagnostics: [],
  createdAt: '2026-12-11T14:35:00.000Z',
  updatedAt: '2026-12-11T14:36:03.788Z',
  startedAt: '2026-12-11T14:35:10.000Z',
  completedAt: '2026-12-11T14:36:03.788Z',
};

function render(program: string, view: AnalysisView | null = VIEW): string {
  return renderToStaticMarkup(<RendererWrapper program={program} view={view} />);
}

function RendererWrapper({
  program,
  view,
}: {
  readonly program: string;
  readonly view: AnalysisView | null;
}): ReactElement {
  if (view === null) {
    return <Renderer response={program} library={answerLibrary} />;
  }
  return (
    <AnswerFactsProvider view={view} garden={GARDEN} ask={() => undefined}>
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>
  );
}

describe('the Answer component library', () => {
  it('renders a Stat from the stored analysis, not from the model', () => {
    const html = render(
      'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("files")',
    );

    expect(html).toContain('Files indexed');
    expect(html).toContain('28');
  });

  it('reads package and dependency counts from the stored arrays', () => {
    expect(statValue(VIEW, 'packages')).toBe(1);
    expect(statValue(VIEW, 'dependencies')).toBe(1);
    expect(statValue({ ...VIEW, counts: null }, 'files')).toBeNull();
  });

  it('shows a dash and a screen-reader label when the analysis has no count', () => {
    const html = render('root = Stack([total])\ntotal = Stat("folders")', {
      ...VIEW,
      counts: null,
    });

    expect(html).toContain('—');
    expect(html).toContain('Not recorded');
  });

  it('says the analysis is missing when no facts provider is present', () => {
    const html = render('root = Stack([total])\ntotal = Stat("files")', null);

    expect(html).toContain('The analysis is not available.');
    expect(html).not.toContain('28');
  });

  it('drops an unknown component without breaking the rest of the answer', () => {
    const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');
    const result = parser.parse(
      'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("files")\nother = MadeUp("nope")',
    );

    // Unknown components are parsed but unreachable from root, so the renderer
    // drops them instead of failing the whole answer.
    expect(result.meta.orphaned).toContain('other');
    expect(result.meta.errors).toHaveLength(0);

    const html = render(
      'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("files")\nother = MadeUp("nope")',
    );
    expect(html).toContain('Files indexed');
    expect(html).toContain('28');
    expect(html).not.toContain('nope');
  });

  it('drops an invalid prop without breaking the rest of the answer', () => {
    const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');
    const result = parser.parse(
      'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("bogus")',
    );

    expect(result.meta.errors.length).toBeGreaterThan(0);

    const html = render(
      'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("bogus")',
    );
    expect(html).toContain('Files indexed');
    expect(html).not.toContain('28');
  });

  it('declares the no-digit rule for model-written text in the spec schema', () => {
    const heading = answerLibrary.toJSONSchema().$defs?.Heading as
      | { properties?: { text?: { pattern?: string } } }
      | undefined;

    expect(heading?.properties?.text?.pattern).toBe('^[^0-9]*$');
  });

  it('keeps at most the requested rows and reports the total', () => {
    const window = limitRows([1, 2, 3, 4, 5], 2);

    expect(window.rows).toEqual([1, 2]);
    expect(window.total).toBe(5);
    expect(window.hidden).toBe(3);
  });

  it('names all seventeen Answer components in the committed spec', () => {
    expect(Object.keys(answerLibrarySpec.components).sort()).toEqual(
      [
        'BlastRadiusTable',
        'CommunityTable',
        'DependencyBreakdown',
        'DependencyTable',
        'DiagnosticGroups',
        'FileKindBreakdown',
        'FilterBy',
        'FocusGraph',
        'FollowUps',
        'Heading',
        'HubFilesTable',
        'ImportersTable',
        'Note',
        'PackageTable',
        'Stack',
        'Stat',
        'TopDependencies',
      ].sort(),
    );
    expect(answerLibrarySpec.root).toBe('Stack');
  });
  it('keeps the committed spec in sync with the browser library', () => {
    const live = {
      ...answerLibrary.toSpec(),
      schema: answerLibrary.toJSONSchema(),
      promptOptions: answerPromptOptions,
    };

    // Compare the wire form both sides serialize to: `toSpec()` types `root`
    // as optional even though the library always sets it.
    expect(JSON.parse(JSON.stringify(answerLibrarySpec))).toEqual(JSON.parse(JSON.stringify(live)));
  });
});
