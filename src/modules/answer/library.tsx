import {
  createLibrary,
  defineComponent,
  type PromptOptions,
  reactive,
} from '@openuidev/react-lang';
import {
  createAnswerCheck,
  LABEL_WITHOUT_DIGITS,
  MAX_HEADING_LENGTH,
  MAX_NOTE_LENGTH,
} from '@shared/answer-check';
import { MAX_QUESTION_LENGTH } from '@shared/ask-limits';
import { z } from 'zod';
import { DependencyBreakdownView } from './breakdown';
import { DiagnosticGroupsView } from './diagnostic-groups';
import {
  DEFAULT_ROW_LIMIT,
  limitRows,
  MAX_ROW_LIMIT,
  STAT_METRICS,
  statLabel,
  statValue,
  useAnswerFacts,
} from './facts';
import { FILTER_FIELDS, FilterView } from './filter';
import {
  BlastRadiusTableView,
  CommunityTableView,
  FileKindBreakdownView,
  FocusGraphView,
  HubFilesTableView,
  ImportersTableView,
} from './graph-parts';
import { MissingAnalysis } from './parts';
import { questionKey, questionTemplateSchema, resolveQuestions } from './question-template';
import { DependencyTableBody, PackageTableBody, TopDependenciesBody } from './tables';

/**
 * The one `Answer` component library: the browser renders with it and the
 * server's committed spec is generated from it, so the two can never drift.
 *
 * The model chooses components and what each should show. Every fact on screen
 * is read from the stored `Analysis` by the component itself (ADR 0009).
 */

/** Short model-written labels. A digit here would look like a stated fact. */
function label(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .regex(LABEL_WITHOUT_DIGITS, {
      message: 'Labels must not contain digits; show counts with Stat.',
    })
    .describe('A short label written by the model. Never contains a digit.');
}

const headingLabel = label(MAX_HEADING_LENGTH);
const noteLabel = label(MAX_NOTE_LENGTH);

const rowLimit = z
  .number()
  .int()
  .min(1)
  .max(MAX_ROW_LIMIT)
  .optional()
  .describe(`Maximum rows to show. Defaults to ${DEFAULT_ROW_LIMIT}.`);

const selector = z
  .string()
  .min(1)
  .max(80)
  .optional()
  .describe('An exact name to filter by, copied from the question. The component reads the rows.');

/**
 * A file, folder or package path copied from the question. A deep path can
 * be as long as the question it came from, so the cap is the question cap.
 */
const pathSelector = z
  .string()
  .min(1)
  .max(MAX_QUESTION_LENGTH)
  .optional()
  .describe('An exact name or path copied from the question. The component reads the rows.');

/** The schema is the rule; the renderer drops text that breaks it. */
function readLabel(schema: typeof headingLabel, text: string): string | null {
  const parsed = schema.safeParse(text);
  return parsed.success ? parsed.data : null;
}

/** `Stat` — one count read from the stored analysis. */
export const Stat = defineComponent({
  name: 'Stat',
  description:
    'Show one exact count read from the stored analysis: files, folders, packages, dependencies or diagnostics. Use this for every number; never write a number in text.',
  props: z.object({
    metric: z.enum(STAT_METRICS).describe('Which stored count to show.'),
  }),
  component: ({ props }) => {
    const facts = useAnswerFacts();
    if (facts === null) return <MissingAnalysis />;
    const value = statValue(facts.view, props.metric);
    return (
      <div
        className={
          facts.garden === undefined
            ? 'rounded-[var(--radius-sm)] border border-[var(--wb-line)] px-4 py-3'
            : undefined
        }
      >
        <p className="text-[var(--wb-muted)] text-sm">{statLabel(props.metric)}</p>
        <p className="text-display font-semibold leading-tight tracking-[-0.02em]">
          {value === null ? (
            <>
              <span aria-hidden="true">—</span>
              <span className="sr-only">Not recorded</span>
            </>
          ) : (
            value.toLocaleString()
          )}
        </p>
      </div>
    );
  },
});

/** `Heading` — a short title. */
export const Heading = defineComponent({
  name: 'Heading',
  description: 'A short title for the answer. Never contains a number.',
  props: z.object({ text: headingLabel }),
  component: ({ props }) => {
    const text = readLabel(headingLabel, props.text);
    const isTitled = useAnswerFacts()?.garden?.isTitled === true;
    if (text === null || isTitled) return null;
    return (
      <h3 className="font-semibold text-[1.125rem] tracking-[-0.01em] [overflow-wrap:anywhere]">
        {text}
      </h3>
    );
  },
});

/** `Note` — a short sentence, used when the analysis cannot answer. */
export const Note = defineComponent({
  name: 'Note',
  description:
    'A short plain sentence. Use it to say that gitg cannot answer a question yet, or to explain an empty result. Never contains a number.',
  props: z.object({ text: noteLabel }),
  component: ({ props }) => {
    const text = readLabel(noteLabel, props.text);
    if (text === null) return null;
    return <p className="text-[var(--wb-muted)] text-sm [overflow-wrap:anywhere]">{text}</p>;
  },
});

/**
 * `FollowUps` — tappable chips that ask one of gitg's fixed questions.
 *
 * The model chooses a question kind and, for a targeted kind, the target it
 * copied from the question. gitg writes the chip wording and resolves the
 * target against the loaded graph and stored analysis, so a chip can never
 * contain model text; unknown kinds, free text and targets the graph does
 * not hold are dropped by the schema and the resolver.
 */
export const FollowUps = defineComponent({
  name: 'FollowUps',
  description:
    'Tappable follow-up questions under an answer. Each chip is one fixed template: a kind (hubs, communities, file-kinds, packages, shared-deps, diagnostics, blast-radius, importers or package-deps), plus for blast-radius, importers and package-deps the target copied from the question. gitg writes the wording, so never write a question yourself. Never contains a number.',
  props: z.object({
    questions: z
      .array(questionTemplateSchema)
      .min(1)
      .max(4)
      .describe('One fixed question template per chip.'),
  }),
  component: ({ props }) => {
    const facts = useAnswerFacts();
    const resolved = resolveQuestions(facts?.graph ?? null, facts?.view ?? null, props.questions);
    // A chip never repeats a question already asked in this visit. The rail
    // records asked questions by gitg's wording, and `resolveQuestions` words
    // each kind + target uniquely (a shared file name falls back to its path),
    // so the label check and the `questionKey` dedupe name the same question.
    const asked = facts?.asked;
    const questions = asked === undefined ? resolved : resolved.filter((q) => !asked.has(q.label));
    if (questions.length === 0) return null;
    const askNext = ({ kind, target, label }: (typeof questions)[number]): void => {
      if (facts?.askTemplate === undefined) facts?.ask(label);
      else facts.askTemplate({ kind, ...(target !== undefined ? { target } : {}) });
    };
    if (facts?.garden !== undefined) {
      return (
        <section aria-label="Ask next">
          <p>Ask next</p>
          {facts.garden.rows({
            items: questions,
            first: questions.length,
            rowOf: (question) => ({
              key: questionKey(question),
              name: question.label,
              onUse: () => askNext(question),
            }),
          })}
        </section>
      );
    }
    return (
      <ul className="flex flex-wrap gap-2">
        {questions.map((question) => (
          <li key={questionKey(question)}>
            <button
              type="button"
              onClick={() => askNext(question)}
              className="inline-flex min-h-11 max-w-full items-center rounded-[var(--radius-sm)] border border-[var(--wb-line-strong)] bg-[var(--wb-surface)] px-3 py-1.5 text-left text-[var(--wb-ink)] text-sm [overflow-wrap:anywhere] transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--wb-panel)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-[var(--wb-accent)] focus-visible:outline-offset-2"
            >
              {question.label}
            </button>
          </li>
        ))}
      </ul>
    );
  },
});

/** `FilterBy` — a row of choices that narrows the components sharing its `$variable`. */
export const FilterBy = defineComponent({
  // Not `Filter`: OpenUI Lang has a built-in function of that name, which wins.
  name: 'FilterBy',
  description:
    'A row of choices that narrows the tables under it without another question. Declare a $variable, pass it here and pass the same $variable to the table argument it narrows. gitg reads the choices from the stored analysis, so never list them.',
  props: z.object({
    by: z
      .enum(FILTER_FIELDS)
      .describe(
        'What to narrow by: dependency-kind for the DependencyTable kind, ecosystem for the PackageTable or DependencyTable ecosystem, file-class for the HubFilesTable fileClass or the FocusGraph fileClass target.',
      ),
    // `describe` copies a schema and would lose the mark, so it stays inside.
    value: reactive(z.string().optional().describe('The $variable that holds the choice.')),
  }),
  component: ({ props }) => <FilterView by={props.by} value={props.value} />,
});

/** `PackageTable` — packages, optionally filtered by ecosystem or name. */
export const PackageTable = defineComponent({
  name: 'PackageTable',
  description:
    'A table of workspace packages, read from the stored analysis. Filter by ecosystem or a name fragment when the question names one.',
  props: z.object({
    ecosystem: selector.describe('Only packages in this ecosystem. Omit for every ecosystem.'),
    nameContains: selector.describe('Only packages whose name contains this word.'),
    limit: rowLimit,
  }),
  component: ({ props }) => {
    const facts = useAnswerFacts();
    if (facts === null) return <MissingAnalysis />;
    return (
      <PackageTableBody
        facts={facts}
        ecosystem={props.ecosystem}
        nameContains={props.nameContains}
        limit={props.limit}
      />
    );
  },
});

/** `DependencyTable` — declared dependencies, optionally filtered. */
export const DependencyTable = defineComponent({
  name: 'DependencyTable',
  description:
    'A table of declared dependencies with the manifest each comes from. Answer "who depends on X" with this component and name X.',
  props: z.object({
    name: selector.describe('Only dependencies with this exact name.'),
    kind: selector.describe('Only dependencies of this kind, e.g. prod or dev.'),
    ecosystem: selector.describe('Only dependencies in this ecosystem.'),
    packageName: selector.describe('Only dependencies declared by the package with this name.'),
    limit: rowLimit,
  }),
  component: ({ props }) => {
    const facts = useAnswerFacts();
    if (facts === null) return <MissingAnalysis />;
    return (
      <DependencyTableBody
        facts={facts}
        name={props.name}
        kind={props.kind}
        ecosystem={props.ecosystem}
        packageName={props.packageName}
        limit={props.limit}
      />
    );
  },
});

/** `TopDependencies` — dependencies shared by the most packages. */
export const TopDependencies = defineComponent({
  name: 'TopDependencies',
  description:
    'Dependencies declared by the most packages, most shared first. Answer "which is shared the most" with this component.',
  props: z.object({ limit: rowLimit }),
  component: ({ props }) => {
    const facts = useAnswerFacts();
    if (facts === null) return <MissingAnalysis />;
    return <TopDependenciesBody facts={facts} limit={props.limit} />;
  },
});

/** `DependencyBreakdown` — dependency mix as a bar chart. */
export const DependencyBreakdown = defineComponent({
  name: 'DependencyBreakdown',
  description:
    'The mix of dependencies as a bar chart, by ecosystem or by kind. Use when the question asks for the shape or distribution.',
  props: z.object({
    by: z.enum(['ecosystem', 'kind']).describe('Group dependencies by ecosystem or by kind.'),
  }),
  component: ({ props }) => <DependencyBreakdownView by={props.by} />,
});

/** `DiagnosticGroups` — diagnostics grouped by code. */
export const DiagnosticGroups = defineComponent({
  name: 'DiagnosticGroups',
  description:
    'Diagnostics from parsing, grouped by code with example paths. Use when the question asks what went wrong.',
  props: z.object({
    code: selector.describe('Only diagnostics with this code.'),
    limit: rowLimit,
    examplePaths: z.boolean().optional().describe('Show example paths for each group.'),
  }),
  component: ({ props }) => (
    <DiagnosticGroupsView code={props.code} limit={props.limit} examplePaths={props.examplePaths} />
  ),
});

/**
 * Stage direction. It names what to show on the Sigma graph; the browser
 * resolves which nodes match. It renders nothing itself on a hit.
 */
export const FocusGraph = defineComponent({
  name: 'FocusGraph',
  description:
    'Point the Sigma graph at one slice: the most connected files (hubs), the blast radius of a named file, a named package, a named folder, a file class, a community, files with diagnostics, or isolated files. It never writes coordinates or counts. Copy any target name only from the question; an unmatched target leaves the graph as it is.',
  props: z.object({
    kind: z
      .enum([
        'hubs',
        'blastRadius',
        'package',
        'folder',
        'fileClass',
        'community',
        'diagnostics',
        'isolated',
      ])
      .describe('Which slice of the graph to show.'),
    target: pathSelector.describe(
      'A file, package, folder or file-class name copied from the question. Required for blastRadius, package, folder and fileClass when the question names one; omit for hubs, community, diagnostics and isolated.',
    ),
    community: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Community id, for kind community.'),
    limit: rowLimit.describe('For hubs: maximum hub files to show.'),
  }),
  component: ({ props }) => (
    <FocusGraphView
      kind={props.kind}
      target={props.target}
      community={props.community}
      limit={props.limit}
    />
  ),
});

/** `ImportersTable` — the files that directly import one named file. */
export const ImportersTable = defineComponent({
  name: 'ImportersTable',
  description:
    'The files that directly import one file, read from the graph. Answer "what imports X" or "who uses X" with this component and name X copied from the question. Tapping a row flies the graph straight to that file.',
  props: z.object({
    target: pathSelector.describe(
      'The file whose direct importers to list, copied from the question.',
    ),
    limit: rowLimit,
  }),
  component: ({ props }) => <ImportersTableView target={props.target} limit={props.limit} />,
});

/** `HubFilesTable` — file nodes ranked by import degree. */
export const HubFilesTable = defineComponent({
  name: 'HubFilesTable',
  description:
    'Files ranked by how many imports touch them, most connected first, read from the graph. Every count is read, never written. Tapping a row flies the graph straight to that file.',
  props: z.object({
    fileClass: selector.describe(
      'Only files of this class, e.g. source or test. Omit for every class.',
    ),
    limit: rowLimit,
  }),
  component: ({ props }) => <HubFilesTableView fileClass={props.fileClass} limit={props.limit} />,
});

/** `BlastRadiusTable` — impacted files grouped/ordered by hop depth. */
export const BlastRadiusTable = defineComponent({
  name: 'BlastRadiusTable',
  description:
    'Files impacted by one file, grouped by how many import hops away they are, read from the graph. Name the file copied from the question, or omit it to use the most connected file. Tapping a row flies the graph straight to that file.',
  props: z.object({
    target: pathSelector.describe('The file to measure impact from, copied from the question.'),
    maxDepth: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional()
      .describe('Maximum import hops from the target file.'),
    limit: rowLimit,
  }),
  component: ({ props }) => (
    <BlastRadiusTableView target={props.target} maxDepth={props.maxDepth} limit={props.limit} />
  ),
});

/** `CommunityTable` — Louvain clusters with file counts and hub files. */
export const CommunityTable = defineComponent({
  name: 'CommunityTable',
  description:
    'Communities of tightly coupled files with their file counts and each hub file, read from the graph. Tapping a row focuses that community on the graph.',
  props: z.object({ limit: rowLimit }),
  component: ({ props }) => <CommunityTableView limit={props.limit} />,
});

/** `FileKindBreakdown` — file counts by file class. */
export const FileKindBreakdown = defineComponent({
  name: 'FileKindBreakdown',
  description:
    'How many files fall in each file class, largest first, read from the graph. Tapping a row focuses that kind of file on the graph.',
  props: z.object({}),
  component: () => <FileKindBreakdownView />,
});

/** `Stack` — the root and the only container. */
export const Stack = defineComponent({
  name: 'Stack',
  description: 'The root of every answer. Stacks the answer components top to bottom.',
  props: z.object({
    children: z.array(
      z.union([
        Heading.ref,
        Note.ref,
        Stat.ref,
        FilterBy.ref,
        PackageTable.ref,
        DependencyTable.ref,
        TopDependencies.ref,
        DependencyBreakdown.ref,
        DiagnosticGroups.ref,
        FocusGraph.ref,
        HubFilesTable.ref,
        ImportersTable.ref,
        BlastRadiusTable.ref,
        CommunityTable.ref,
        FileKindBreakdown.ref,
        FollowUps.ref,
      ]),
    ),
  }),
  component: ({ props, renderNode }) => (
    <div className="flex flex-col gap-4">{renderNode(props.children)}</div>
  ),
});

export const answerLibrary = createLibrary({
  id: 'gitg-answer',
  root: 'Stack',
  components: [
    Stack,
    Heading,
    Note,
    Stat,
    FilterBy,
    PackageTable,
    DependencyTable,
    TopDependencies,
    DependencyBreakdown,
    DiagnosticGroups,
    FocusGraph,
    HubFilesTable,
    ImportersTable,
    BlastRadiusTable,
    CommunityTable,
    FileKindBreakdown,
    FollowUps,
  ],
});

/** The shared blank-answer check, bound to the library this browser renders with. */
export const checkAnswer = createAnswerCheck(answerLibrary.toJSONSchema(), 'Stack');

/**
 * Prompt options the OpenUI prompt sends. They carry gitg's rules, never
 * user-written text.
 */
export const answerPromptOptions: PromptOptions = {
  preamble:
    'You compose a small answer interface for one analyzed repository. The analysis itself is never shown to you: choose components and tell each one what to show.',
  additionalRules: [
    'Answer only with A) the components below. Never write a number and never state a fact; every count, name and path is read by the component.',
    'Use Stat for every count. Use PackageTable or DependencyTable for rows. Use Note when the analysis cannot answer.',
    'The Sigma graph is already on screen. FocusGraph points it at one slice (hubs, the blast radius of a named file, a package, a folder, a file class, a community, diagnostics, or isolated files) and names what to show, never where to draw it; a program with none leaves the graph as it is.',
    'Use HubFilesTable for the most connected files, ImportersTable for the files that directly import one file, BlastRadiusTable for what depends on a file grouped by import hops, CommunityTable for communities with their hub files, and FileKindBreakdown for file counts by kind. Every row tap flies the graph without another model call.',
    'FollowUps takes fixed question templates, never free text: a kind (hubs, communities, file-kinds, packages, shared-deps, diagnostics, blast-radius, importers or package-deps) plus the target copied from the question for blast-radius, importers and package-deps.',
    'Copy a target name only from the question or the previous answer; never invent one. A target the graph does not hold is dropped.',
    'Use FilterBy above a DependencyTable, PackageTable or HubFilesTable when the person may want to narrow it. Start its $variable at an empty string to show everything, or at the value the question names. A $variable is only for FilterBy; never use operators, conditions or functions.',
    'If the question asks about git history, code quality, file contents or anything these components cannot show, reply with Note and FollowUps that point at answerable templates.',
    'Keep every Heading, Note and label short and free of digits.',
    'The root must be Stack. Do not use tools, queries or prose outside the program.',
  ],
  examples: [
    'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("files")',
    'root = Stack([title, rows])\ntitle = Heading("Declared dependencies")\nrows = DependencyTable("react")',
    'root = Stack([focus, hubs, next])\nfocus = FocusGraph("hubs")\nhubs = HubFilesTable()\nnext = FollowUps([{kind: "diagnostics"}])',
    'root = Stack([focus, impact, groups, next])\nfocus = FocusGraph("blastRadius", "src/a.ts")\nimpact = BlastRadiusTable("src/a.ts")\ngroups = CommunityTable()\nnext = FollowUps([{kind: "communities"}])',
    'root = Stack([title, pick, rows])\n$kind = ""\ntitle = Heading("Declared dependencies")\npick = FilterBy("dependency-kind", $kind)\nrows = DependencyTable(null, $kind)',
    'root = Stack([pick, focus, hubs])\n$class = "test"\npick = FilterBy("file-class", $class)\nfocus = FocusGraph("fileClass", $class)\nhubs = HubFilesTable($class)',
    'root = Stack([note, next])\nnote = Note("gitg cannot answer that yet")\nnext = FollowUps([{kind: "hubs"}, {kind: "diagnostics"}])',
  ],
};

export { limitRows };
