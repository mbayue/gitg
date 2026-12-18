import { MAX_QUESTION_LENGTH } from '@shared/ask-limits';
import { z } from 'zod';
import type { AnalysisView } from '@/api/contracts';
import type { ParsedGraph } from '@/modules/graph';
import { findGraphNode } from './graph-facts';
import { packageLabel } from './package-label';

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
    .max(MAX_QUESTION_LENGTH)
    .optional()
    .describe(
      'A file, folder or package name copied from the question. Required for blast-radius and package-deps; omit it for every other kind.',
    ),
});

export type QuestionTemplate = z.infer<typeof questionTemplateSchema>;

/** One chip resolved against the graph/analysis, ready for gitg to write its program. */
export interface QuestionRequest {
  readonly kind: QuestionKind;
  /** The resolved target (a node path or a package label); absent for repository-wide kinds. */
  readonly target?: string;
}

/** One chip ready to render: gitg's wording and the target it resolved to. */
export interface AskedQuestion extends QuestionRequest {
  readonly label: string;
}

/**
 * A chip's identity: its kind plus the target gitg resolved. Two chips about
 * different files are different questions even when the files share a name.
 */
export function questionKey(question: QuestionRequest): string {
  return `${question.kind}\u0000${question.target ?? ''}`;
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
      return 'What issues were found during analysis?';
    case 'blast-radius':
      return `What is the blast radius of ${targetLabel ?? 'the most connected file'}?`;
    case 'package-deps':
      return `What does ${targetLabel ?? 'this repository'} depend on?`;
  }
}

/**
 * Resolves a `package-deps` target against the stored packages first (the
 * analysis is authoritative for package names), then against package nodes
 * in the loaded graph. Returns the canonical label gitg should use, the same
 * `packageLabel` the package table rows show. A graph package node only
 * resolves through the stored package whose `rootPath` is the node's path,
 * so its label is never the server-computed node label; without one there
 * is no chip.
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
    packages.find((pkg) => packageLabel(pkg).toLowerCase() === wanted) ??
    packages.find((pkg) => (pkg.name ?? '').toLowerCase() === wanted) ??
    packages.find((pkg) => pkg.rootPath.toLowerCase() === wanted) ??
    packages.find((pkg) => packageLabel(pkg).toLowerCase().includes(wanted));
  if (found !== undefined) return packageLabel(found);

  if (graph === null) return undefined;
  const node = findGraphNode(graph, target);
  if (node === undefined || node.attributes.kind !== 'package') return undefined;
  const stored = packages.find((pkg) => pkg.rootPath === node.attributes.path);
  return stored === undefined ? undefined : packageLabel(stored);
}

/**
 * Resolves every template the model chose against the loaded graph and the
 * stored analysis. A template whose kind is unknown, whose target is
 * missing, or whose target matches nothing is dropped, and a chip never
 * repeats another kind and target; the renderer drops text that is not a
 * template before this runs. A file whose name another node shares is worded
 * by its path, so each label names exactly one question.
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
        // The path is the precise program target; the label words the chip
        // unless another node shares it, then the path does.
        const { label: name, path } = node.attributes;
        resolvedTarget = path === '' ? name : path;
        const wanted = name.toLowerCase();
        const shared = (graph?.nodes ?? []).some(
          (other) => other.key !== node.key && other.attributes.label.toLowerCase() === wanted,
        );
        displayLabel = shared ? resolvedTarget : name;
      } else {
        const label = resolvePackageTarget(graph, view, target);
        if (label === undefined) continue;
        resolvedTarget = label;
        displayLabel = label;
      }
    }

    const request: QuestionRequest = {
      kind,
      ...(resolvedTarget !== undefined ? { target: resolvedTarget } : {}),
    };
    const key = questionKey(request);
    if (seen.has(key)) continue;
    seen.add(key);
    asked.push({ ...request, label: questionFor(kind, displayLabel) });
  }

  return asked;
}
