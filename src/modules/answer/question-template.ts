import { z } from 'zod';
import type { WorldIsland, WorldView } from '@/api/contracts';

/**
 * The fixed question menu a `FollowUps` chip may ask: a kind plus, for an
 * Island question, the Island named in the person's question. gitg writes the
 * wording, so a chip can never carry model text or invent a subject (ADR 0009).
 */

/** Every question gitg can answer from the World without a model call. */
export const QUESTION_KINDS = [
  'dependencies',
  'dependents',
  'contains',
  'largest',
  'imports',
  'diagnostics',
] as const;

export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** The level a World draws, which decides the folders/packages wording. */
export type WorldLevel = WorldView['level'];

/** The wire shape of one chip: a kind and the Island the model named. */
export const questionTemplateSchema = z.object({
  kind: z
    .enum(QUESTION_KINDS)
    .describe('The fixed question gitg answers for this chip. Never write the question yourself.'),
  island: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe(
      'The Island name copied from the question. Required for dependencies, dependents and contains; omit it for largest, imports and diagnostics.',
    ),
});

export type QuestionTemplate = z.infer<typeof questionTemplateSchema>;

/** A chip resolved against the World, ready for gitg to write its program. */
export interface QuestionRequest {
  readonly kind: QuestionKind;
  /** The Island's stable key; absent for the world-wide kinds. */
  readonly islandKey?: string;
}

/** One chip ready to render: gitg's wording and the Island it resolved to. */
export interface AskedQuestion extends QuestionRequest {
  readonly label: string;
}

/** `largest`, `imports` and `diagnostics` ask about the whole World, not one Island. */
export function needsIsland(kind: QuestionKind): boolean {
  return kind !== 'largest' && kind !== 'imports' && kind !== 'diagnostics';
}

/** The fixed question an Island tap asks: what it depends on, or what it contains. */
export function islandQuestionKind(island: Pick<WorldIsland, 'kind'>): QuestionKind {
  return island.kind === 'package' || island.kind === 'root' ? 'dependencies' : 'contains';
}

/** gitg's own wording for one question; the model never writes it. */
export function questionFor(
  kind: QuestionKind,
  islandLabel?: string,
  level: WorldLevel = 'folders',
): string {
  const subject = islandLabel ?? 'the repository';
  switch (kind) {
    case 'dependencies':
      return `What does ${subject} depend on?`;
    case 'dependents':
      return `Who depends on ${subject}?`;
    case 'contains':
      return `What does ${subject} contain?`;
    case 'largest':
      return 'Where do the most files live?';
    case 'imports':
      return level === 'packages'
        ? 'Which packages depend on each other most?'
        : 'Which folders import each other most?';
    case 'diagnostics':
      return 'What went wrong during parsing?';
  }
}

/**
 * Finds an Island by its key, label or path, case-insensitively. A partial
 * label resolves too, so a name the person typed loosely still lands.
 */
export function findIsland(world: WorldView, name: string): WorldIsland | undefined {
  const wanted = name.trim().toLowerCase();
  if (wanted.length === 0) return undefined;
  return (
    world.islands.find((island) => island.key.toLowerCase() === wanted) ??
    world.islands.find((island) => island.label.toLowerCase() === wanted) ??
    world.islands.find((island) => island.path.toLowerCase() === wanted) ??
    world.islands.find((island) => island.label.toLowerCase().includes(wanted))
  );
}

/**
 * Resolves every template the model chose against the World. A template whose
 * kind or Island is unknown is dropped, and a chip never repeats another; the
 * renderer drops text that is not a template before this runs.
 */
export function resolveQuestions(
  world: WorldView | null,
  templates: readonly QuestionTemplate[],
): AskedQuestion[] {
  const asked: AskedQuestion[] = [];
  const seen = new Set<string>();

  for (const template of templates) {
    const parsed = questionTemplateSchema.safeParse(template);
    if (!parsed.success) continue;
    const { kind, island } = parsed.data;

    const found = needsIsland(kind)
      ? world === null || island === undefined
        ? undefined
        : findIsland(world, island)
      : undefined;
    if (needsIsland(kind) && found === undefined) continue;

    const label = questionFor(kind, found?.label, world?.level);
    if (seen.has(label)) continue;
    seen.add(label);
    asked.push({
      kind,
      ...(found !== undefined ? { islandKey: found.key } : {}),
      label,
    });
  }

  return asked;
}
