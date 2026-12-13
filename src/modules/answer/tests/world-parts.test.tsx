import { describe, expect, it } from 'bun:test';
import { createParser, Renderer } from '@openuidev/react-lang';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AnalysisView } from '@/api/contracts';
import { AnswerFactsProvider, answerLibrary, type WorldView } from '@/modules/answer';
import {
  EMPTY_WORLD,
  FOLDER_WORLD,
  PACKAGE_WORLD,
  TRUNCATED_VIEW,
  WORLD_VIEW,
} from './world-fixtures';

/**
 * Golden programs for the World cards and the fixed chips. Every stated count
 * comes from the fixture World, and a dropped or capped row says so in words.
 */

interface RenderOptions {
  readonly world?: WorldView | null;
  readonly view?: AnalysisView;
  readonly asked?: ReadonlySet<string>;
}

function render(program: string, options: RenderOptions = {}): string {
  return renderToStaticMarkup(
    <Program
      program={program}
      {...(options.world !== undefined ? { world: options.world } : {})}
      {...(options.view !== undefined ? { view: options.view } : {})}
      {...(options.asked !== undefined ? { asked: options.asked } : {})}
    />,
  );
}

function Program({
  program,
  world = PACKAGE_WORLD,
  view = WORLD_VIEW,
  asked,
}: {
  readonly program: string;
  readonly world?: WorldView | null;
  readonly view?: AnalysisView;
  readonly asked?: ReadonlySet<string>;
}): ReactElement {
  return (
    <AnswerFactsProvider
      view={view}
      ask={() => undefined}
      askTemplate={() => undefined}
      world={world}
      {...(asked !== undefined ? { asked } : {})}
    >
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>
  );
}

function parseErrors(program: string): number {
  const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');
  return parser.parse(program).meta.errors.length;
}

describe('IslandTable', () => {
  it('renders every island with its file count and the total', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable()');

    expect(html).toContain('@zod/mini');
    expect(html).toContain('repository root');
    expect(html).toContain('2 islands.');
    expect(html).toContain('Files');
  });

  it('shows the largest islands only and says how many it hid', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable(null, 1)');

    expect(html).toContain('@zod/mini');
    expect(html).not.toContain('repository root');
    expect(html).toContain('Showing 1 of 2 islands.');
  });

  it('names one island’s largest sub-folders instead', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable("repository root")');

    expect(html).toContain('Largest sub-folders of repository root');
    expect(html).toContain('2 largest sub-folders.');
    expect(html).toContain('scripts');
    expect(html).toContain('18');
  });

  it('says when an island has no sub-folders instead of drawing an empty table', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable("test")', {
      world: FOLDER_WORLD,
    });

    expect(html).toContain('test has no sub-folders to show.');
    expect(html).not.toContain('<table');
  });

  it('drops an island the World does not hold', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable("not-an-island")');

    expect(html).toContain('That island is not in this world.');
    expect(html).not.toContain('<table');
  });

  it('says a World with no islands is empty', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable()', { world: EMPTY_WORLD });

    expect(html).toContain('This world has no islands.');
    expect(html).not.toContain('<table');
  });

  it('says when the island cap merged the smallest islands', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable()', {
      world: { ...PACKAGE_WORLD, truncated: true },
    });

    expect(html).toContain('more islands than gitg draws');
    expect(html).toContain('merged into everything else');
  });

  it('repeats the analysis cap notice when the analysis itself was truncated', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable()', {
      view: TRUNCATED_VIEW,
    });

    expect(html).toContain('some analysis limits were reached');
  });

  it('taps an island row to ask what that island depends on or contains', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable()');

    expect(html).toContain('aria-label="Ask: What does @zod/mini depend on?"');
    expect(html).toContain('aria-label="Ask: What does repository root depend on?"');
  });

  it('taps a folder row to ask what that folder contains', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable()', {
      world: FOLDER_WORLD,
    });

    expect(html).toContain('aria-label="Ask: What does src contain?"');
  });

  it('says the answer is not staged on a World when there is none', () => {
    const html = render('root = Stack([islands])\nislands = IslandTable()', { world: null });

    expect(html).toContain('This answer is not staged on a World.');
  });
});

describe('BridgeTable', () => {
  it('lists the folders that import the named one, heaviest first, with the total', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable("src", "in")', {
      world: FOLDER_WORLD,
    });

    expect(html).toContain('Bridges of src');
    expect(html).toContain('Imports');
    expect(html).toContain('2 bridges.');
    expect(html.indexOf('test')).toBeLessThan(html.indexOf('example'));
    expect(html).toContain('178');
    expect(html).toContain('40');
  });

  it('counts packages, not dependency rows, in a package World and hides the weight', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable("@zod/mini", "in")');

    expect(html).toContain('Bridges of @zod/mini');
    expect(html).toContain('repository root');
    expect(html).toContain('1 package.');
    // One bridge per package pair, so a package-world weight column would only
    // ever show ones; the badge and this card count the same rows.
    expect(html).not.toContain('Imports');
  });

  it('lists every bridge in a folder World when no island is named', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable()', {
      world: FOLDER_WORLD,
    });

    expect(html).toContain('2 bridges.');
    expect(html).toContain('test');
    expect(html).toContain('src');
  });

  it('says when no bridge connects the island', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable("test", "in")', {
      world: FOLDER_WORLD,
    });

    expect(html).toContain('No bridges connect this island.');
  });

  it('says when a World has no bridges at all', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable()', { world: EMPTY_WORLD });

    expect(html).toContain('No bridges join these islands.');
  });

  it('taps a bridge row to ask what the importing island depends on', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable("src", "in")', {
      world: FOLDER_WORLD,
    });

    expect(html).toContain('aria-label="Ask: What does test depend on?"');
    expect(html).toContain('aria-label="Ask: What does example depend on?"');
  });

  it('drops the target column when a filtered list repeats the same target', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable("@zod/mini", "in")');

    expect(html).toContain('>Island</th>');
    expect(html).not.toContain('>To</th>');
    expect(html).toContain('repository root');
    expect(html).not.toContain('>@zod/mini</td>');
  });

  it('drops the source column when a list of one island’s dependencies repeats it', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable("repository root", "out")');

    expect(html).toContain('>Island</th>');
    expect(html).not.toContain('>From</th>');
    expect(html).toContain('@zod/mini');
    expect(html).not.toContain('>repository root</td>');
  });

  it('drops an island the World does not hold', () => {
    const html = render('root = Stack([bridges])\nbridges = BridgeTable("not-an-island")');

    expect(html).toContain('That island is not in this world.');
  });
});

describe('FollowUps chips', () => {
  it('renders gitg’s wording for template chips, one native button each', () => {
    const html = render(
      'root = Stack([next])\nnext = FollowUps([{kind: "largest"}, {kind: "diagnostics"}])',
    );

    expect(html.match(/<button type="button"/g)).toHaveLength(2);
    expect(html).toContain('Where do the most files live?');
    expect(html).toContain('What went wrong during parsing?');
    expect(html).not.toContain('tabindex="-1"');
  });

  it('names the island the model copied from the question', () => {
    const html = render(
      'root = Stack([next])\nnext = FollowUps([{kind: "dependents", island: "@zod/mini"}])',
    );

    expect(html).toContain('Who depends on @zod/mini?');
  });

  it('rejects free text in the schema and drops it', () => {
    const program = 'root = Stack([next])\nnext = FollowUps(["How many packages?"])';

    expect(parseErrors(program)).toBeGreaterThan(0);
    expect(render(program)).not.toContain('<button');
  });

  it('drops an island the World does not hold and keeps the answerable chip', () => {
    const program =
      'root = Stack([next])\nnext = FollowUps([{kind: "dependencies", island: "not-an-island"}, {kind: "largest"}])';

    expect(parseErrors(program)).toBe(0);
    const html = render(program);
    expect(html.match(/<button type="button"/g)).toHaveLength(1);
    expect(html).toContain('Where do the most files live?');
    expect(html).not.toContain('not-an-island');
  });

  it('rejects an unknown kind in the schema', () => {
    const program = 'root = Stack([next])\nnext = FollowUps([{kind: "everything"}])';

    expect(parseErrors(program)).toBeGreaterThan(0);
    expect(render(program)).not.toContain('<button');
  });

  it('never repeats a question already asked in this visit', () => {
    const html = render(
      'root = Stack([next])\nnext = FollowUps([{kind: "largest"}, {kind: "diagnostics"}])',
      { asked: new Set(['Where do the most files live?']) },
    );

    expect(html).not.toContain('Where do the most files live?');
    expect(html).toContain('What went wrong during parsing?');
  });

  it('declares templates, not text, in the committed wire shape', () => {
    const def = answerLibrary.toJSONSchema().$defs?.FollowUps as
      | {
          properties?: {
            questions?: {
              items?: {
                type?: string;
                required?: string[];
                properties?: { kind?: { enum?: string[] }; island?: { maxLength?: number } };
              };
            };
          };
        }
      | undefined;
    const items = def?.properties?.questions?.items;

    expect(items?.type).toBe('object');
    expect(items?.required).toEqual(['kind']);
    expect(items?.properties?.kind?.enum).toEqual([
      'dependencies',
      'dependents',
      'contains',
      'largest',
      'imports',
      'diagnostics',
    ]);
    expect(items?.properties?.island?.maxLength).toBe(80);
  });
});
