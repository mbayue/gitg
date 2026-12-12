import { createLibrary, defineComponent, type PromptOptions } from '@openuidev/react-lang';
import { z } from 'zod';
import { DependencyBreakdownView } from './breakdown';
import { DiagnosticGroupsView } from './diagnostic-groups';
import { limitRows, statLabel, statValue, useAnswerFacts } from './facts';
import { MissingAnalysis } from './parts';
import { DependencyTableBody, PackageTableBody, TopDependenciesBody } from './tables';
import { BridgeTableView, IslandTableView } from './world-parts';

/**
 * The one `Answer` component library: the browser renders with it and the
 * server's committed spec is generated from it, so the two can never drift.
 *
 * The model chooses components and what each should show. Every fact on screen
 * is read from the stored `Analysis` by the component itself (ADR 0009).
 */

/** Short model-written labels. A digit here would look like a stated fact. */
const shortLabel = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[^0-9]*$/, {
    message: 'Labels must not contain digits; show counts with Stat.',
  })
  .describe('A short label written by the model. Never contains a digit.');

const rowLimit = z
  .number()
  .int()
  .min(1)
  .max(50)
  .optional()
  .describe('Maximum rows to show. Defaults to 10.');

const selector = z
  .string()
  .min(1)
  .max(80)
  .optional()
  .describe('An exact name to filter by, copied from the question. The component reads the rows.');

/** The schema is the rule; the renderer drops text that breaks it. */
function readLabel(text: string): string | null {
  const parsed = shortLabel.safeParse(text);
  return parsed.success ? parsed.data : null;
}

/** `Stat` — one count read from the stored analysis. */
export const Stat = defineComponent({
  name: 'Stat',
  description:
    'Show one exact count read from the stored analysis: files, folders, packages, dependencies or diagnostics. Use this for every number; never write a number in text.',
  props: z.object({
    metric: z
      .enum(['files', 'folders', 'packages', 'dependencies', 'diagnostics'])
      .describe('Which stored count to show.'),
  }),
  component: ({ props }) => {
    const facts = useAnswerFacts();
    if (facts === null) return <MissingAnalysis />;
    const value = statValue(facts.view, props.metric);
    return (
      <div className="rounded-[var(--radius-sm)] border border-[var(--card-line)] px-4 py-3">
        <p className="text-[var(--card-muted)] text-sm">{statLabel(props.metric)}</p>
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
  props: z.object({ text: shortLabel }),
  component: ({ props }) => {
    const text = readLabel(props.text);
    if (text === null) return null;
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
  props: z.object({ text: shortLabel }),
  component: ({ props }) => {
    const text = readLabel(props.text);
    if (text === null) return null;
    return <p className="text-[var(--card-muted)] text-sm [overflow-wrap:anywhere]">{text}</p>;
  },
});

/**
 * `FollowUps` — tappable chips that ask a new independent question.
 *
 * #63 turns each chip into a fixed question template (kind plus Island); the
 * props stay free text until then so every model program written today keeps
 * working. This component is the seam, not a second schema.
 */
export const FollowUps = defineComponent({
  name: 'FollowUps',
  description:
    'Tappable follow-up questions under an answer. Each chip asks a new independent question. Never contains a number.',
  props: z.object({
    questions: z.array(shortLabel).min(1).max(4).describe('Questions to offer, one per chip.'),
  }),
  component: ({ props }) => {
    const facts = useAnswerFacts();
    const questions = props.questions
      .map(readLabel)
      .filter((question): question is string => question !== null);
    if (questions.length === 0) return null;
    return (
      <ul className="flex flex-wrap gap-2">
        {questions.map((question) => (
          <li key={question}>
            <button
              type="button"
              onClick={() => facts?.ask(question)}
              className="inline-flex min-h-11 items-center rounded-full border border-[var(--card-line)] bg-[var(--pill)] px-3 text-[var(--card-ink)] text-sm transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--pill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
            >
              {question}
            </button>
          </li>
        ))}
      </ul>
    );
  },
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
 * Stage directions. They name what to show; the World resolves which islands.
 * #62 wires their effect on the camera and the haze; here they are valid
 * components that render nothing, so a model program using them never breaks.
 */
export const Focus = defineComponent({
  name: 'Focus',
  description:
    'Point the World at one subject: the dependents of a named island, what a named island depends on, the largest islands, or one named island. It never writes coordinates.',
  props: z.object({
    subject: z
      .string()
      .min(1)
      .max(80)
      .describe('An island name copied from the question, or the word largest.'),
    direction: z
      .enum(['dependents', 'dependencies', 'largest', 'island'])
      .optional()
      .describe('What relationship to show. Defaults to the island itself.'),
  }),
  component: () => null,
});

/** `Haze` — show where parsing went wrong, without naming a path. */
export const Haze = defineComponent({
  name: 'Haze',
  description: 'Haze the islands that hold diagnostics. Do not write paths or counts.',
  props: z.object({
    what: z.enum(['diagnostics']).describe('The only weather gitg can show today.'),
  }),
  component: () => null,
});

/** `IslandTable` — islands with their file counts, or one island's sub-folders. */
export const IslandTable = defineComponent({
  name: 'IslandTable',
  description:
    'A table of islands with their file counts, read from the World. Name one island to show what it contains instead.',
  props: z.object({
    island: selector.describe('Only this island, by name. Omit for the largest islands.'),
    limit: rowLimit,
  }),
  component: ({ props }) => <IslandTableView island={props.island} limit={props.limit} />,
});

/** `BridgeTable` — the islands joined to one island, read from the World. */
export const BridgeTable = defineComponent({
  name: 'BridgeTable',
  description:
    'A table of bridges between islands, read from the World. Name one island and a direction to show what depends on it or what it depends on.',
  props: z.object({
    island: selector.describe('Only bridges touching this island, by name.'),
    direction: z
      .enum(['in', 'out', 'both'])
      .optional()
      .describe('Bridges into the island, out of it, or both. Defaults to both.'),
  }),
  component: ({ props }) => <BridgeTableView island={props.island} direction={props.direction} />,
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
        PackageTable.ref,
        DependencyTable.ref,
        TopDependencies.ref,
        DependencyBreakdown.ref,
        DiagnosticGroups.ref,
        Focus.ref,
        Haze.ref,
        IslandTable.ref,
        BridgeTable.ref,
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
    PackageTable,
    DependencyTable,
    TopDependencies,
    DependencyBreakdown,
    DiagnosticGroups,
    Focus,
    Haze,
    IslandTable,
    BridgeTable,
    FollowUps,
  ],
});

/**
 * Prompt options the OpenUI cloud prompt sends. They carry gitg's rules, never
 * user-written text.
 */
export const answerPromptOptions: PromptOptions = {
  preamble:
    'You compose a small answer interface for one analyzed repository. The analysis itself is never shown to you: choose components and tell each one what to show.',
  additionalRules: [
    'Answer only with A) the components below. Never write a number and never state a fact; every count, name and path is read by the component.',
    'Use Stat for every count. Use PackageTable or DependencyTable for rows. Use Note when the analysis cannot answer.',
    'If the question asks about git history, code quality, file contents or anything these components cannot show, reply with Note and FollowUps that point at answerable questions.',
    'Keep every Heading, Note and FollowUps label short and free of digits.',
    'The root must be Stack. Do not use tools, queries or prose outside the program.',
  ],
  examples: [
    'root = Stack([title, total])\ntitle = Heading("Files indexed")\ntotal = Stat("files")',
    'root = Stack([title, rows])\ntitle = Heading("Declared dependencies")\nrows = DependencyTable("react")',
    'root = Stack([note, next])\nnote = Note("gitg cannot answer that yet")\nnext = FollowUps(["How many packages are there?"])',
  ],
};

export { limitRows };
