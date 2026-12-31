import { type StateField, useIsStreaming, useStateField } from '@openuidev/react-lang';
import { type ReactNode, useEffect, useId } from 'react';
import type { AnalysisView } from '@/api/contracts';
import { formatFileClassLabel, type ParsedGraph } from '@/modules/graph';
import { useAnswerFacts } from './facts';
import { selectFileKindBreakdown } from './graph-facts';
import { formatDependencyKind } from './parts';

/**
 * `FilterBy`: one row of choices that narrows the rest of an `Answer` in place.
 *
 * The program declares a `$variable` and gives it to the `FilterBy` and to the
 * components it narrows. The choices are read from the stored `Analysis` and
 * `Graph`, so the model never writes one, and changing it asks nothing.
 */

export const FILTER_FIELDS = ['dependency-kind', 'ecosystem', 'file-class'] as const;

export type FilterField = (typeof FILTER_FIELDS)[number];

const FILTER_LABELS: Readonly<Record<FilterField, string>> = {
  'dependency-kind': 'Dependency kind',
  ecosystem: 'Ecosystem',
  'file-class': 'File class',
};

export interface FilterOption {
  readonly value: string;
  readonly label: string;
}

/** The distinct values one field takes in this analysis, in a stable order. */
export function filterOptions(
  field: FilterField,
  view: AnalysisView,
  graph: ParsedGraph | null,
): FilterOption[] {
  switch (field) {
    case 'dependency-kind':
      return [...new Set((view.dependencies ?? []).map((dependency) => dependency.kind))]
        .map((kind) => ({ value: kind, label: formatDependencyKind(kind) }))
        .sort((left, right) => left.label.localeCompare(right.label));
    case 'ecosystem':
      return [
        ...new Set(
          [...(view.packages ?? []), ...(view.dependencies ?? [])].map((row) => row.ecosystem),
        ),
      ]
        .sort((left, right) => left.localeCompare(right))
        .map((ecosystem) => ({ value: ecosystem, label: ecosystem }));
    case 'file-class':
      return graph === null
        ? []
        : selectFileKindBreakdown(graph).map((row) => ({
            value: row.fileClass,
            label: row.fileClass,
          }));
  }
}

/**
 * The choice a `$variable` currently names, or `''` for all. A program may
 * start from a value the person named in other letter case.
 */
export function matchFilterOption(options: readonly FilterOption[], value: unknown): string {
  if (typeof value !== 'string') return '';
  const wanted = value.trim().toLowerCase();
  return options.find((option) => option.value.toLowerCase() === wanted)?.value ?? '';
}

export function FilterView({
  by,
  value,
}: {
  readonly by: FilterField;
  readonly value?: StateField<string | undefined>;
}): ReactNode {
  const id = useId();
  const facts = useAnswerFacts();
  const field = useStateField(`filter-${by}`, value);
  const streaming = useIsStreaming();
  const options = facts === null ? [] : filterOptions(by, facts.view, facts.graph);
  const selected = matchFilterOption(options, field.value);
  // A starting value this analysis does not hold would empty the table while
  // the filter reads "All", so it is cleared once the choices are known.
  const stale =
    field.isReactive &&
    !streaming &&
    options.length > 0 &&
    typeof field.value === 'string' &&
    field.value !== '' &&
    selected === '';
  const { setValue } = field;
  useEffect(() => {
    if (stale) setValue('');
  }, [stale, setValue]);

  // Nothing listens to an unbound filter, and one choice narrows nothing.
  if (!field.isReactive || options.length < 2) return null;

  const choices: readonly FilterOption[] = [{ value: '', label: 'All' }, ...options];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would announce a form; these are toggles.
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <span id={id} className="text-[var(--wb-muted)] text-sm">
        {FILTER_LABELS[by]}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {choices.map((choice) => {
          const active = choice.value === selected;
          return (
            <button
              key={choice.value}
              type="button"
              aria-pressed={active}
              disabled={streaming}
              onClick={() => setValue(choice.value)}
              className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-sm)] border px-3 text-sm transition-[background-color,border-color,transform] duration-[140ms] ease-[var(--ease)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-[var(--wb-accent)] focus-visible:outline-offset-2 ${
                active
                  ? 'border-[var(--wb-accent)] bg-[var(--wb-accent-soft)] font-medium text-[var(--wb-ink)]'
                  : 'border-[var(--wb-line-strong)] bg-[var(--wb-surface)] text-[var(--wb-ink)] hover:bg-[var(--wb-panel)]'
              }`}
            >
              {by === 'file-class' && facts?.garden !== undefined
                ? formatFileClassLabel(choice.label)
                : choice.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
