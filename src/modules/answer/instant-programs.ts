import type { QuestionKind } from './question-template';

/**
 * The `Answer program`s gitg writes itself, for the fixed question menu. They
 * go through the same library and renderer as a model's program and cost no
 * model call.
 */

/**
 * `root = Stack([...])` plus one line per statement, in declaration order. A
 * name starting with `$` declares a `FilterBy` variable, which is not a child.
 */
export function answerProgram(statements: ReadonlyArray<readonly [string, string]>): string {
  const names = statements
    .map(([name]) => name)
    .filter((name) => !name.startsWith('$'))
    .join(', ');
  const lines = statements.map(([name, value]) => `${name} = ${value}`);
  return [`root = Stack([${names}])`, ...lines].join('\n');
}

/**
 * The fixed-template program for one question kind: every digit still comes
 * from a component reading the stored analysis or graph; these strings only
 * name components (and, for targeted kinds, the resolved target).
 */
export function programForKind(kind: QuestionKind, target?: string): string {
  const quoted = target === undefined ? 'null' : JSON.stringify(target);
  switch (kind) {
    case 'hubs':
      return answerProgram([
        ['h', 'Heading("Most connected files")'],
        ['f', 'FocusGraph("hubs")'],
        ['$class', '""'],
        ['pick', 'FilterBy("file-class", $class)'],
        ['t', 'HubFilesTable($class)'],
      ]);
    case 'communities':
      return answerProgram([
        ['h', 'Heading("Communities")'],
        ['t', 'CommunityTable()'],
      ]);
    case 'file-kinds':
      return answerProgram([
        ['h', 'Heading("Files by kind")'],
        ['t', 'FileKindBreakdown()'],
      ]);
    case 'packages':
      return answerProgram([
        ['h', 'Heading("Packages")'],
        ['$ecosystem', '""'],
        ['pick', 'FilterBy("ecosystem", $ecosystem)'],
        ['t', 'PackageTable($ecosystem)'],
      ]);
    case 'shared-deps':
      return answerProgram([
        ['h', 'Heading("Most shared dependencies")'],
        ['t', 'TopDependencies()'],
      ]);
    case 'diagnostics':
      return answerProgram([
        ['h', 'Heading("Analysis diagnostics")'],
        ['f', 'FocusGraph("diagnostics")'],
        ['t', 'DiagnosticGroups()'],
      ]);
    case 'blast-radius':
      return answerProgram([
        ['h', 'Heading("Blast radius")'],
        ['t', `BlastRadiusTable(${quoted})`],
      ]);
    case 'importers':
      return answerProgram([
        ['h', 'Heading("Direct importers")'],
        ['t', `ImportersTable(${quoted})`],
      ]);
    case 'package-deps':
      return answerProgram([
        ['h', 'Heading("Declared dependencies")'],
        ['f', `FocusGraph("package", ${quoted})`],
        ['$kind', '""'],
        ['pick', 'FilterBy("dependency-kind", $kind)'],
        ['t', `DependencyTable(null, $kind, null, ${quoted})`],
      ]);
  }
}
