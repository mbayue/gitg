import type { ReactNode, RefObject } from 'react';

/**
 * The one way into the World: a bar under the summary's stats. It stays hidden
 * for analyses opened with a GitHub token, because Ask is public-only.
 */
export function AskBar({
  buttonRef,
  onOpen,
}: {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onOpen}
      className="mb-5 flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-sm)] border border-[var(--card-line)] bg-[var(--field)] px-4 text-left transition-[background-color] duration-[140ms] ease-[var(--ease)] hover:bg-[var(--accent-soft)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] focus-visible:outline-offset-2"
    >
      <span className="font-semibold text-[var(--card-ink)]">Ask gitg</span>
      <span className="text-[var(--card-muted)] text-sm">
        Ask about counts, packages or diagnostics
      </span>
      <span aria-hidden="true" className="ml-auto text-[var(--card-muted)] text-sm">
        Open
      </span>
    </button>
  );
}
