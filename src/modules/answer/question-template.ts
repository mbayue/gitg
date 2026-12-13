import { z } from 'zod';
import type { AnalysisView } from '@/api/contracts';
import type { ParsedGraph } from '@/modules/graph';
import { findGraphNode } from './graph-facts';

/**
 * The fixed question menu a `FollowUps` chip may ask: a kind plus, for a
 * targeted question, the name copied from the person's question. gitg
 * writes the wording and resolves the target against the loaded graph or
 * the stored analysis, so a chip can never carry model text or invent a
 * subject (ADR 0009). `FollowUps` never accepts free-text questions.
 */

/** Every question gitg can answer from the stored analysis and graph without a model call. */
export const QUESTION_KINDS = [
  'hubs',
  'communities',
  'file-kinds',
  'packages',
  'shared-deps',
  'diagnostics',
  'blast-radius',
  'package-deps',
] as const;

export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** The wire shape of one chip: a kind and the optional target copied from the question. */
export const questionTemplateSchema = z.object({
  kind: z
    .enum(QUESTION_KINDS)
    .describe('The fixed question gitg answers for this chip. Never write the question yourself.'),
  target: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe(
      'A file, folder or package name copied from the question. Required for blast-radius and package-deps; omit it for every other kind.',
    ),
});

export type QuestionTemplate = z.infer<typeof questionTemplateSchema>;

/** A chip resolved against the graph/analysis, ready for gitg to write its program. */
export interface QuestionRequest {
  readonly kind: QuestionKind;
  /** The resolved target (a node path or a package label); absent for repository-wide kinds. */
  readonly target?: string;
}

/** One chip ready to render: gitg's wording and the target it resolved to. */
export interface AskedQuestion extends QuestionRequest {
  readonly label: string;
}

/** `blast-radius` and `package-deps` ask about one named file or package. */
export function needsTarget(kind: QuestionKind): boolean {
  return kind === 'blast-radius' || kind === 'package-deps';
}

/** gitg's own wording for one question; the model never writes it. */
export function questionFor(kind: QuestionKind, targetLabel?: string): string {
  switch (kind) {
    case 'hubs':
      return 'Which files are the most connected?';
    case 'communities':
      return 'How do files group into communities?';
    case 'file-kinds':
      return 'What kinds of files are in this repository?';
    case 'packages':
      return 'Which packages are in this repository?';
    case 'shared-deps':
      return 'Which dependencies are shared by the most packages?';
    case 'diagnostics':
      return 'What went wrong during parsing?';
    case 'blast-radius':
      return `What is the blast radius of ${targetLabel ?? 'the most connected file'}?`;
    case 'package-deps':
      return `What does ${targetLabel ?? 'this repository'} depend on?`;
  }
}

/** The name a package row shows; mirrors `packageLabel` in `tables.tsx`. */
function viewPackageLabel(pkg: NonNullable<AnalysisView['packages']>[number]): string {
  if (pkg.name !== undefined && pkg.name !== '') return pkg.name;
  return pkg.rootPath === '' ? pkg.manifestPath : pkg.rootPath;
}

/**
 * Resolves a `package-deps` target against the stored packages first (the
 * analysis is authoritative for package names), then against package nodes
 * in the loaded graph. Returns the canonical label gitg should use.
 */
function resolvePackageTarget(
  graph: ParsedGraph | null,
  view: AnalysisView | null,
  target: string,
): string | undefined {
  const wanted = target.trim().toLowerCase();
  if (wanted.length === 0) return undefined;
  const packages = view?.packages ?? [];
  const found =
    packages.find((pkg) => viewPackageLabel(pkg).toLowerCase() === wanted) ??
    packages.find((pkg) => (pkg.name ?? '').toLowerCase() === wanted) ??
    packages.find((pkg) => pkg.rootPath.toLowerCase() === wanted) ??
    packages.find((pkg) => viewPackageLabel(pkg).toLowerCase().includes(wanted));
  if (found !== undefined) return viewPackageLabel(found);

  if (graph === null) return undefined;
  const node = findGraphNode(graph, target);
  if (node === undefined || node.attributes.kind !== 'package') return undefined;
  return node.attributes.label;
}

/**
 * Resolves every template the model chose against the loaded graph and the
 * stored analysis. A template whose kind is unknown, whose target is
 * missing, or whose target matches nothing is dropped, and a chip never
 * repeats another; the renderer drops text that is not a template before
 * this runs.
 */
export function resolveQuestions(
  graph: ParsedGraph | null,
  view: AnalysisView | null,
  templates: readonly QuestionTemplate[],
): AskedQuestion[] {
  const asked: AskedQuestion[] = [];
  const seen = new Set<string>();

  for (const template of templates) {
    const parsed = questionTemplateSchema.safeParse(template);
    if (!parsed.success) continue;
    const { kind, target } = parsed.data;

    let resolvedTarget: string | undefined;
    let displayLabel: string | undefined;
    if (needsTarget(kind)) {
      if (target === undefined) continue;
      if (kind === 'blast-radius') {
        const node = findGraphNode(graph, target);
        if (node === undefined) continue;
        // The path is the precise program target; the label words the chip.
        resolvedTarget = node.attributes.path === '' ? node.attributes.label : node.attributes.path;
        displayLabel = node.attributes.label;
      } else {
        const label = resolvePackageTarget(graph, view, target);
        if (label === undefined) continue;
        resolvedTarget = label;
        displayLabel = label;
      }
    }

    const label = questionFor(kind, displayLabel);
    if (seen.has(label)) continue;
    seen.add(label);
    asked.push({
      kind,
      ...(resolvedTarget !== undefined ? { target: resolvedTarget } : {}),
      label,
    });
  }

  return asked;
}
