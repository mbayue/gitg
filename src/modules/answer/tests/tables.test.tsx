import { describe, expect, it } from 'bun:test';
import { createParser, Renderer } from '@openuidev/react-lang';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AnalysisView } from '@/api/contracts';
import {
  AnswerFactsProvider,
  type AnswerGarden,
  answerLibrary,
  dependencyNameMatches,
  filterDependencies,
  filterPackages,
  limitRows,
  packageLabel,
  packageNameQuestion,
  sharedDependencies,
  type TableRowRequest,
} from '@/modules/answer';
import { analysis, largeView, TABLE_VIEW, TRUNCATED_VIEW } from './fixtures';
import { GARDEN, rowsOf } from './garden-fixture';

/** What each row of this program asks when a person uses it, as Ask receives it. */
function requestsOf(program: string): TableRowRequest[] {
  const asked: TableRowRequest[] = [];
  const garden: AnswerGarden = {
    ...GARDEN,
    rows: ({ items, rowOf }) => {
      for (const item of items) rowOf(item).onUse?.();
      return null;
    },
  };
  renderToStaticMarkup(
    <AnswerFactsProvider
      view={TABLE_VIEW}
      garden={garden}
      ask={() => undefined}
      askTableRow={(request) => asked.push(request)}
    >
      <Renderer response={program} library={answerLibrary} />
    </AnswerFactsProvider>,
  );
  return asked;
}

function render(program: string, view: AnalysisView = TABLE_VIEW): string {
  return renderToStaticMarkup(<Wrapper program={program} view={view} />);
}

function Wrapper({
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

/** The golden programs the model would write for the three table questions. */
const GOLDEN = {
  packages:
    'root = Stack([title, rows])\ntitle = Heading("Packages")\nrows = PackageTable("npm", "web", 5)',
  dependencies:
    'root = Stack([title, rows])\ntitle = Heading("Dependents")\nrows = DependencyTable("react", null, "npm", null, 10)',
  shared:
    'root = Stack([title, rows])\ntitle = Heading("Shared dependencies")\nrows = TopDependencies(5)',
} as const;

describe('golden package and dependency programs', () => {
  it('parse without errors and render their rows from the stored analysis', () => {
    const parser = createParser(answerLibrary.toJSONSchema(), 'Stack');
    for (const [name, program] of Object.entries(GOLDEN)) {
      const result = parser.parse(program);
      expect(result.meta.errors, name).toHaveLength(0);

      const html = render(program);
      expect(rowsOf(html).length, name).toBeGreaterThan(0);
    }
  });

  it('renders a package row with its manifest and ecosystem', () => {
    const html = render('root = Stack([rows])\nrows = PackageTable("npm", "web", 5)');

    expect(rowsOf(html)).toEqual(['@gitg/web | apps/web/package.json · npm']);
  });

  it('filters packages by ecosystem and name fragment', () => {
    expect(filterPackages(TABLE_VIEW.packages, { ecosystem: 'NPM' }).map(packageLabel)).toEqual([
      'gitg-mock',
      '@gitg/web',
    ]);
    expect(filterPackages(TABLE_VIEW.packages, { nameContains: 'WEB' }).map(packageLabel)).toEqual([
      '@gitg/web',
    ]);
    expect(filterPackages(TABLE_VIEW.packages, { ecosystem: 'python' })).toEqual([]);
  });

  it('matches nameContains against the label a row shows, path included for unnamed packages', () => {
    expect(
      filterPackages(TABLE_VIEW.packages, { nameContains: 'cmd/go' }).map(packageLabel),
    ).toEqual(['cmd/go']);
  });

  it('renders an explicit empty state when no package matches', () => {
    const html = render('root = Stack([rows])\nrows = PackageTable("rust", null, 5)');

    expect(html).toContain('No packages match this filter.');
    expect(rowsOf(html)).toEqual([]);
  });
});

describe('dependency matching', () => {
  it('matches npm names case-insensitively', () => {
    expect(
      filterDependencies(TABLE_VIEW.dependencies, { name: 'react' }).map((dep) => dep.name),
    ).toEqual(['react', 'React']);
  });

  it('normalizes PyPI names and treats crates.io underscores as hyphens', () => {
    expect(
      filterDependencies(TABLE_VIEW.dependencies, { name: 'DJANGO' }).map((dep) => dep.name),
    ).toEqual(['Django']);
    expect(
      filterDependencies(TABLE_VIEW.dependencies, { name: 'SERDE-JSON' }).map((dep) => dep.name),
    ).toEqual(['serde_json', 'serde-json']);
    expect(dependencyNameMatches('pip', 'zope.interface', 'ZOPE_INTERFACE')).toBe(true);
  });

  it('keeps Go module paths case-sensitive', () => {
    expect(filterDependencies(TABLE_VIEW.dependencies, { name: 'github.com/react/foo' })).toEqual(
      [],
    );
    expect(
      filterDependencies(TABLE_VIEW.dependencies, { name: 'github.com/React/foo' }),
    ).toHaveLength(1);
  });

  it('filters by kind, ecosystem and owning package', () => {
    expect(
      filterDependencies(TABLE_VIEW.dependencies, { kind: 'DEV', ecosystem: 'cargo' }).map(
        (dep) => dep.name,
      ),
    ).toEqual(['serde-json']);
    expect(
      filterDependencies(
        TABLE_VIEW.dependencies,
        { packageName: '@gitg/web' },
        TABLE_VIEW.packages,
      ).map((dep) => dep.name),
    ).toEqual(['React', 'react-dom']);
    expect(
      filterDependencies(TABLE_VIEW.dependencies, { packageName: 'nobody' }, TABLE_VIEW.packages),
    ).toEqual([]);
  });

  it('counts distinct owning packages and orders by the most shared', () => {
    const ranked = sharedDependencies(TABLE_VIEW.dependencies);

    expect(ranked[0]).toEqual({ name: 'react', ecosystem: 'npm', packages: 2 });
    // serde_json and serde-json are one crates.io name declared by one package.
    const serde = ranked.find((row) => row.ecosystem === 'cargo' && row.name === 'serde_json');
    expect(serde?.packages).toBe(1);
    expect(ranked).toHaveLength(7);
  });

  it('matches a dependency name with unusual characters as text, never markup', () => {
    const html = render(
      'root = Stack([rows])\nrows = DependencyTable(null, null, "npm", null, 10)',
    );

    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(html).not.toContain('<img');
  });
});

describe('row totals, truncation and row questions', () => {
  it('hands over every row when it shows only some, and no count beside the button', () => {
    const html = render('root = Stack([rows])\nrows = DependencyTable(null, null, "npm", null, 2)');

    expect(rowsOf(html)).toHaveLength(2);
    expect(html).toContain('Show all 4');
    expect(html).not.toContain('4 dependencies.');
  });

  it('names a single row in the singular', () => {
    const html = render(
      'root = Stack([rows])\nrows = DependencyTable("django", null, null, null, 10)',
    );

    expect(html).toContain('1 dependency.');
  });

  it('reports the full count when every row fits', () => {
    const html = render('root = Stack([rows])\nrows = PackageTable(null, null, 50)');

    expect(html).toContain('5 packages.');
    expect(html).not.toContain('Show all');
  });

  it('shows the analysis truncation warning with the table', () => {
    const html = render('root = Stack([rows])\nrows = TopDependencies(5)', TRUNCATED_VIEW);

    expect(html).toContain('some analysis limits were reached');
  });

  it('renders an explicit empty state when no dependency was recorded', () => {
    const html = render(
      'root = Stack([rows])\nrows = TopDependencies(5)',
      analysis({ dependencies: null }),
    );

    expect(html).toContain('No dependencies were recorded in this analysis.');
  });

  it('makes every row a button', () => {
    const html = render('root = Stack([rows])\nrows = PackageTable(null, null, 50)');

    expect(rowsOf(html)).toHaveLength(5);
    expect(html.match(/<button/g)).toHaveLength(5);
  });

  it('lets a dependency row lead to the packages that depend on it', () => {
    const program = 'root = Stack([rows])\nrows = DependencyTable(null, null, "pip", null, 10)';

    expect(rowsOf(render(program))[0]).toStartWith('Django | ');
    expect(requestsOf(program)[0]).toEqual({
      kind: 'dependency-dependents',
      dependencyName: 'Django',
    });
  });

  it('leads with the owning package when filtered by dependency name', () => {
    const program = 'root = Stack([rows])\nrows = DependencyTable("django", null, null, null, 10)';

    expect(rowsOf(render(program))[0]).toStartWith('service | ');
    // Not the question this list already answers.
    expect(requestsOf(program)).toEqual([{ kind: 'package-dependencies', packageName: 'service' }]);
  });
});

describe('a very large analysis', () => {
  it('renders only the requested rows from a 10,000-row fixture, quickly', () => {
    const view = largeView();
    const started = performance.now();
    const html = render(
      'root = Stack([title, rows])\ntitle = Heading("Dependencies")\nrows = DependencyTable(null, null, "npm", null, 10)',
      view,
    );
    const elapsed = performance.now() - started;

    expect(view.dependencies?.length).toBe(10_000);
    expect(html).toContain('Show all 10000');
    expect(rowsOf(html)).toHaveLength(10);
    // Generous: a 10k scan plus ten rows is milliseconds; a freeze is seconds.
    expect(elapsed).toBeLessThan(1000);
  });

  it('ranks shared dependencies over 10,000 rows without rendering them all', () => {
    const html = render('root = Stack([rows])\nrows = TopDependencies(10)', largeView());

    expect(html).toContain('Show all 500');
    expect(rowsOf(html)).toHaveLength(10);
  });
});

describe('the shared row window', () => {
  it('caps at the library maximum even when the program asks for more', () => {
    expect(limitRows(Array.from({ length: 80 }), 50).rows).toHaveLength(50);
    expect(limitRows(Array.from({ length: 80 }), 500).rows).toHaveLength(50);
  });

  it('keeps a package label usable when the package has no name', () => {
    const unnamed = {
      ecosystem: 'go',
      manager: 'go',
      rootPath: 'cmd/go',
      manifestPath: 'cmd/go/go.mod',
    };

    expect(packageNameQuestion(packageLabel(unnamed))).toBe('What does cmd/go depend on?');
  });
});
