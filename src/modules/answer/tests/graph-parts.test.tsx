import { describe, expect, it } from 'bun:test';
import { createParser, Renderer } from '@openuidev/react-lang';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  type AnswerFacts,
  AnswerFactsProvider,
  answerLibrary,
  buildFocusDirection,
  focusBlastRow,
  focusCommunityRow,
  focusFileKindRow,
  focusHubRow,
  NO_MATCHING_NODES,
  openBlastView,
  selectBlastRadiusRows,
  selectCommunityRows,
  selectFileKindBreakdown,
  selectHubFiles,
} from '@/modules/answer';
import type { ParsedGraph } from '@/modules/graph';
import { analysis, GRAPH_FIXTURE } from './fixtures';

/**
 * Golden programs for the graph-backed components. Every row comes from the
 * fixture graph the provider carries; row taps are exercised through the
 * same handler functions the rows call, with an ask spy proving zero model
 * calls (the live click path is proven end to end in `e2e/ask-rail.e2e.ts`).
 */

const VIEW = analysis({
  diagnostics: [
    { path: 'src/b.ts', code: 'source_parse_partial', message: 'Parsed with recovery' },
  ],
});

function render(
  program: string,
  graph: ParsedGraph | null = GRAPH_FIXTURE,
  options: { readonly withFocusGraph?: boolean } = {},
): string {
  return renderToStaticMarkup(
    <Program program={program} graph={graph} withFocusGraph={options.withFocusGraph ?? true} />,
  );
}

function Program({
  program,
  graph,
  withFocusGraph,
}: {
  readonly program: string;
  readonly graph: ParsedGraph | null;
  readonly withFocusGraph: boolean;
}): ReactElement {
  return (
    <AnswerFactsProvider
      view={VIEW}
      graph={graph}
      ask={() => undefined}
      openBlastView={() => undefined}
      {...(withFocusGraph ? { focusGraph: () => undefined } : {})}
    >
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>
  );
}

function factsWithSpies(options: { readonly withBlastView?: boolean } = {}): {
  readonly facts: AnswerFacts;
  readonly calls: { ask: string[]; selected: string[]; focused: unknown[]; blasts: string[] };
} {
  const calls = {
    ask: [] as string[],
    selected: [] as string[],
    focused: [] as unknown[],
    blasts: [] as string[],
  };
  const facts: AnswerFacts = {
    view: VIEW,
    graph: GRAPH_FIXTURE,
    ask: (question: string) => calls.ask.push(question),
    selectGraphNode: (nodeId: string) => calls.selected.push(nodeId),
    focusGraph: (request) => calls.focused.push(request.direction),
    ...(options.withBlastView === false
      ? {}
      : { openBlastView: (nodeId: string) => calls.blasts.push(nodeId) }),
  };
  return { facts, calls };
}

/** Each tappable graph row as `[path, first cell text]`, in rendered order. */
function renderedRows(html: string): Array<readonly [string, string]> {
  const rows: Array<readonly [string, string]> = [];
  for (const match of html.matchAll(/<tr[^>]*aria-label="Select ([^"]+)"[^>]*>(.*?)<\/tr>/g)) {
    const firstCell = /<td[^>]*>(.*?)<\/td>/.exec(match[2] ?? '')?.[1] ?? '';
    rows.push([match[1] ?? '', firstCell.replace(/<[^>]+>/g, '')]);
  }
  return rows;
}

describe('the graph-backed tables', () => {
  it('renders HubFilesTable ranked by import degree from the graph', () => {
    const html = render('root = Stack([rows])\nrows = HubFilesTable()');
    const paths = renderedRows(html).map(([path]) => path);

    expect(html).toContain('Most connected files');
    // a.ts and b.ts both have degree 2; a.ts has more imports in, so it ranks first.
    expect(paths[0]).toBe('src/a.ts');
    expect(paths.indexOf('src/a.ts')).toBeLessThan(paths.indexOf('src/b.ts'));
    expect(paths).toEqual(selectHubFiles(GRAPH_FIXTURE).map((row) => row.path));
  });

  it('filters HubFilesTable by file class from the graph', () => {
    const html = render('root = Stack([rows])\nrows = HubFilesTable("test")');

    expect(html).toContain('a.test.ts');
    expect(html).not.toContain('Select src/b.ts');
  });

  it('renders BlastRadiusTable grouped by hop depth', () => {
    const html = render('root = Stack([rows])\nrows = BlastRadiusTable("src/a.ts")');

    expect(html).toContain('Blast radius of a.ts');
    // b.ts and the test import a.ts directly (hop 1); c.ts imports b.ts (hop 2).
    expect(renderedRows(html)).toEqual([
      ['src/b.ts', '1'],
      ['src/a.test.ts', '1'],
      ['src/c.ts', '2'],
    ]);
  });

  it('renders a calm fallback for a blast target that matches nothing', () => {
    const html = render('root = Stack([rows])\nrows = BlastRadiusTable("nope.ts")');

    expect(html).toContain(NO_MATCHING_NODES);
  });

  it('gives direct and transitive counts and an action opening the blast radius view', () => {
    const html = render('root = Stack([rows])\nrows = BlastRadiusTable("src/a.ts")');

    // 2 files import a.ts directly (b.ts, a.test.ts); c.ts is transitive.
    expect(html).toContain('2 direct · 1 transitive');
    expect(html).toContain('Open blast radius view');
  });

  it('renders CommunityTable with counts and hub files', () => {
    const html = render('root = Stack([rows])\nrows = CommunityTable()');

    expect(html).toContain('Community 0');
    expect(html).toContain('Focus community 0');
    expect(html).toContain('a.ts');
  });

  it('renders ImportersTable with the direct importers of the named file', () => {
    const html = render('root = Stack([rows])\nrows = ImportersTable("src/a.ts")');

    // The listed files import a.ts, so the caption must not read "Imported by a.ts".
    expect(html).toContain('aria-label="Files that import a.ts"');
    expect(html).toContain('Files that import');
    // Row order matches selectImporterRows: sorted by path.
    expect(renderedRows(html).map(([path]) => path)).toEqual(['src/a.test.ts', 'src/b.ts']);
    expect(html).toContain('src/a.test.ts');
    expect(html).toContain('b.ts');
  });

  it('renders a calm empty note when nothing imports the file', () => {
    const html = render('root = Stack([rows])\nrows = ImportersTable("docs/guide.md")');

    expect(html).toContain('docs/guide.md');
    expect(html).toContain('No other files import it directly.');
  });

  it('renders the calm miss note for an importer target that matches nothing', () => {
    const html = render('root = Stack([rows])\nrows = ImportersTable("nope.ts")');

    expect(html).toContain(NO_MATCHING_NODES);
  });

  it('renders FileKindBreakdown counts by class', () => {
    const html = render('root = Stack([rows])\nrows = FileKindBreakdown()');

    expect(html).toContain('Files by kind');
    expect(html).toContain('source');
    expect(html).toContain('Focus source files');
  });

  it('shows an honest loading state while the graph is missing', () => {
    const html = render('root = Stack([rows])\nrows = HubFilesTable()', null);

    expect(html).toContain('The graph is still loading.');
    expect(html).not.toContain('Select src/a.ts');
  });
});

describe('FocusGraph stage direction rendering', () => {
  it('offers a focus action instead of moving the graph itself (ADR 0011)', () => {
    for (const [program, name] of [
      ['root = Stack([f, t])\nf = FocusGraph("hubs")\nt = Heading("Hubs")', 'Most connected files'],
      [
        'root = Stack([f, t])\nf = FocusGraph("blastRadius", "src/a.ts")\nt = Heading("Impact")',
        'Blast radius of a.ts',
      ],
      [
        'root = Stack([f, t])\nf = FocusGraph("community", null, 1)\nt = Heading("Cluster")',
        'Community 1',
      ],
      [
        'root = Stack([f, t])\nf = FocusGraph("diagnostics")\nt = Heading("Problems")',
        'Files with diagnostics',
      ],
    ] as const) {
      // A hit renders one button naming the slice; the graph moves only
      // when the person presses it (ADR 0011).
      const html = render(program);
      expect(html).toContain(`Show on the graph: ${name}`);
    }
  });

  it('offers no dead action on a surface with no graph to move', () => {
    const html = render(
      'root = Stack([f, t])\nf = FocusGraph("hubs")\nt = Heading("Hubs")',
      GRAPH_FIXTURE,
      { withFocusGraph: false },
    );

    expect(html).toContain('Hubs');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(NO_MATCHING_NODES);
  });

  it('renders the calm miss note when the target matches nothing', () => {
    const html = render(
      'root = Stack([f, t])\nf = FocusGraph("blastRadius", "nope.ts")\nt = Heading("Impact")',
    );

    expect(html).toContain(NO_MATCHING_NODES);
    expect(html).toContain('Impact');
  });

  it('renders the calm miss note for a community kind with no id', () => {
    const html = render(
      'root = Stack([f, t])\nf = FocusGraph("community")\nt = Heading("Cluster")',
    );

    expect(html).toContain(NO_MATCHING_NODES);
  });

  it('renders nothing and does not crash while the graph is loading', () => {
    const html = render('root = Stack([f, t])\nf = FocusGraph("hubs")\nt = Heading("Hubs")', null);

    expect(html).toContain('Hubs');
    expect(html).not.toContain(NO_MATCHING_NODES);
    expect(html).not.toContain('Show ');
  });

  it('parses a golden FocusGraph + graph tables program without errors', () => {
    const program = [
      'root = Stack([focus, hubs, impact, groups, kinds, next])',
      'focus = FocusGraph("hubs")',
      'hubs = HubFilesTable()',
      'impact = BlastRadiusTable("src/a.ts")',
      'groups = CommunityTable()',
      'kinds = FileKindBreakdown()',
      'next = FollowUps([{kind: "communities"}])',
    ].join('\n');
    const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');

    expect(parser.parse(program).meta.errors).toEqual([]);
    const html = render(program);
    expect(html).toContain('a.ts');
    expect(html).toContain('Community 0');
  });
});

describe('buildFocusDirection', () => {
  it('builds each direction kind from the props', () => {
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'hubs', limit: 3 })).toEqual({
      kind: 'hubs',
      limit: 3,
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'diagnostics' })).toEqual({
      kind: 'diagnostics',
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'isolated' })).toEqual({
      kind: 'isolated',
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'folder', target: 'src' })).toEqual({
      kind: 'folder',
      path: 'src',
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'package', target: 'web' })).toEqual({
      kind: 'package',
      name: 'web',
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'fileClass', target: 'test' })).toEqual({
      kind: 'fileClass',
      fileClass: 'test',
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'community', community: 1 })).toEqual({
      kind: 'community',
      community: 1,
    });
  });

  it('seeds blast radius from the top hub and resolves named targets to node ids', () => {
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'blastRadius' })).toEqual({
      kind: 'blastRadius',
      nodeId: 'file-a',
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'blastRadius', target: 'a.ts' })).toEqual({
      kind: 'blastRadius',
      nodeId: 'file-a',
    });
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'blastRadius', target: 'nope.ts' })).toEqual({
      kind: 'blastRadius',
      path: 'nope.ts',
    });
  });

  it('cannot build a community direction without an id', () => {
    expect(buildFocusDirection(GRAPH_FIXTURE, { kind: 'community' })).toBeNull();
  });
});

function firstRow<T>(rows: readonly T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('expected at least one row');
  return row;
}

describe('the blast radius action opens the Impact view through the workspace', () => {
  it('a blast radius answer action opens the view for its seed and never asks', () => {
    const { facts, calls } = factsWithSpies();
    const result = selectBlastRadiusRows(GRAPH_FIXTURE, 'src/a.ts');
    const seed = result.seed;
    if (seed === null) throw new Error('expected src/a.ts to resolve');

    openBlastView(facts, result);

    // The resolved seed's node id, so the workspace never re-matches a path.
    expect(seed.path).toBe('src/a.ts');
    expect(calls.blasts).toEqual([seed.nodeId]);
    expect(calls.ask).toEqual([]);
    expect(calls.selected).toEqual([]);
    expect(calls.focused).toEqual([]);
  });

  it('does nothing when the workspace has not wired the seam', () => {
    const { facts, calls } = factsWithSpies({ withBlastView: false });

    openBlastView(facts, selectBlastRadiusRows(GRAPH_FIXTURE, 'src/a.ts'));

    expect(calls.blasts).toEqual([]);
  });

  it('does nothing when the target resolved to no seed', () => {
    const { facts, calls } = factsWithSpies();

    openBlastView(facts, selectBlastRadiusRows(GRAPH_FIXTURE, 'nope.ts'));

    expect(calls.blasts).toEqual([]);
  });
});

describe('graph row taps cost zero Ask calls', () => {
  it('a hub row tap selects the node and never asks', () => {
    const { facts, calls } = factsWithSpies();
    const row = firstRow(selectHubFiles(GRAPH_FIXTURE));

    focusHubRow(facts, row);

    expect(calls.selected).toEqual(['file-a']);
    expect(calls.focused).toEqual([]);
    expect(calls.ask).toEqual([]);
  });

  it('a blast radius row tap selects the impacted node and never asks', () => {
    const { facts, calls } = factsWithSpies();
    const row = firstRow(selectBlastRadiusRows(GRAPH_FIXTURE, 'src/a.ts').rows);

    focusBlastRow(facts, row);

    expect(calls.selected).toEqual(['file-b']);
    expect(calls.ask).toEqual([]);
  });

  it('a community row tap focuses the community and never asks', () => {
    const { facts, calls } = factsWithSpies();
    const row = firstRow(selectCommunityRows(GRAPH_FIXTURE));

    focusCommunityRow(facts, row);

    expect(calls.focused).toEqual([{ kind: 'community', community: 0 }]);
    expect(calls.ask).toEqual([]);
  });

  it('a file-kind row tap focuses the file class and never asks', () => {
    const { facts, calls } = factsWithSpies();
    const row = firstRow(selectFileKindBreakdown(GRAPH_FIXTURE));

    focusFileKindRow(facts, row);

    expect(calls.focused).toEqual([{ kind: 'fileClass', fileClass: 'source' }]);
    expect(calls.ask).toEqual([]);
  });
});
