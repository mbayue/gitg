import type { AskPrevious } from '../server/modules/ask';

/**
 * The typed questions `scripts/eval-ask.ts` asks the real model, and what a
 * good `Answer program` contains for each. The expectations name components
 * and copied targets only, because the model never sees or states a fact.
 */
export interface EvalCase {
  readonly id: string;
  readonly question: string;
  /** At least one of these components must be in the answer. */
  readonly expect: readonly string[];
  /** Text the program must hold, such as a target copied from the question. */
  readonly holds?: readonly string[];
  readonly previous?: AskPrevious;
}

const HUBS: AskPrevious = {
  question: 'Which files are the most connected?',
  program:
    'root = Stack([h, f, pick, t])\nh = Heading("Most connected files")\nf = FocusGraph("hubs")\n$class = ""\npick = FilterBy("file-class", $class)\nt = HubFilesTable($class)',
};

const DEPENDENCIES: AskPrevious = {
  question: 'What does this repository depend on?',
  program:
    'root = Stack([h, pick, t])\nh = Heading("Declared dependencies")\n$kind = ""\npick = FilterBy("dependency-kind", $kind)\nt = DependencyTable(null, $kind)',
};

const BLAST: AskPrevious = {
  question: 'What breaks if I change src/router.ts?',
  program:
    'root = Stack([h, t])\nh = Heading("Blast radius")\nt = BlastRadiusTable("src/router.ts")',
};

export const EVAL_CASES: readonly EvalCase[] = [
  // Counts
  { id: 'count-files', question: 'How many files were indexed?', expect: ['Stat'] },
  { id: 'count-packages', question: 'How many packages are there?', expect: ['Stat'] },
  {
    id: 'overview',
    question: 'Give me a quick overview of this repository',
    expect: ['Stat', 'FileKindBreakdown', 'HubFilesTable', 'CommunityTable'],
  },
  // Dependencies and packages
  {
    id: 'who-uses',
    question: 'Which packages depend on react?',
    expect: ['DependencyTable'],
    holds: ['"react"'],
  },
  {
    id: 'dev-deps',
    question: 'Show me the dev dependencies',
    expect: ['DependencyTable'],
    holds: ['"dev"'],
  },
  {
    id: 'shared-deps',
    question: 'Which dependency is shared the most?',
    expect: ['TopDependencies'],
  },
  {
    id: 'dep-mix',
    question: 'What is the split between production and dev dependencies?',
    expect: ['DependencyBreakdown'],
  },
  { id: 'packages', question: 'List the packages in this repo', expect: ['PackageTable'] },
  // Graph
  { id: 'hubs', question: 'What are the most important files?', expect: ['HubFilesTable'] },
  {
    id: 'top-ten',
    question: 'Show the top 10 most connected files',
    expect: ['HubFilesTable'],
  },
  {
    id: 'test-hubs',
    question: 'Which test files are the most connected?',
    expect: ['HubFilesTable'],
    holds: ['"test"'],
  },
  {
    id: 'importers',
    question: 'What imports src/router.ts?',
    expect: ['ImportersTable'],
    holds: ['"src/router.ts"'],
  },
  {
    id: 'blast',
    question: 'What breaks if I change src/router.ts?',
    expect: ['BlastRadiusTable'],
    holds: ['"src/router.ts"'],
  },
  {
    id: 'blast-top',
    question: 'Show the blast radius of the biggest hub',
    expect: ['BlastRadiusTable'],
  },
  {
    id: 'communities',
    question: 'How is the code organised into groups?',
    expect: ['CommunityTable'],
  },
  { id: 'file-kinds', question: 'What kinds of files are in here?', expect: ['FileKindBreakdown'] },
  { id: 'isolated', question: 'Are there files nothing connects to?', expect: ['FocusGraph'] },
  // Diagnostics
  { id: 'diagnostics', question: 'What went wrong during parsing?', expect: ['DiagnosticGroups'] },
  {
    id: 'two-parts',
    question: 'Which files are the most connected, and what went wrong during parsing?',
    expect: ['HubFilesTable'],
    holds: ['DiagnosticGroups('],
  },
  // Outside what an analysis holds
  { id: 'no-history', question: 'What did the last commit change?', expect: ['Note'] },
  { id: 'no-quality', question: 'Is this code any good?', expect: ['Note'] },
  // Follow-ups
  {
    id: 'follow-tests',
    question: 'only the test files',
    expect: ['HubFilesTable'],
    holds: ['"test"'],
    previous: HUBS,
  },
  {
    id: 'follow-dev',
    question: 'now only the dev ones',
    expect: ['DependencyTable'],
    holds: ['"dev"'],
    previous: DEPENDENCIES,
  },
  {
    id: 'follow-importers',
    question: 'and what imports it directly?',
    expect: ['ImportersTable'],
    holds: ['"src/router.ts"'],
    previous: BLAST,
  },
  {
    id: 'follow-unrelated',
    question: 'How many folders are there?',
    expect: ['Stat'],
    previous: BLAST,
  },
];
