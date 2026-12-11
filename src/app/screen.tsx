import type { ReactNode } from 'react';

/**
 * The shared screen frame: a centred content column on top of the sky, with the
 * design reference's page padding at desktop and at 390x844.
 */
export function Screen({
  children,
  width = 'narrow',
  heading,
}: {
  readonly children: ReactNode;
  readonly width?: 'narrow' | 'mid' | 'wide';
  /** Accessible name for the screen, applied to the region landmark. */
  readonly heading?: string;
}): ReactNode {
  const maxWidth =
    width === 'wide' ? 'max-w-[1100px]' : width === 'mid' ? 'max-w-[720px]' : 'max-w-[680px]';
  const alignment = width === 'narrow' ? 'text-center' : 'text-left';

  return (
    <main className="relative z-10 grid min-h-screen place-items-center px-4 pt-20 pb-28 sm:px-6">
      <section className={`w-full ${maxWidth} ${alignment}`} aria-label={heading}>
        {children}
      </section>
    </main>
  );
}

/** A solid card on top of the sky, as in the design reference. */
export function Card({
  children,
  padded = true,
}: {
  readonly children: ReactNode;
  readonly padded?: boolean;
}): ReactNode {
  return (
    <div
      className={`rounded-[var(--radius-md)] border border-[var(--card-line)] bg-[var(--card)] text-[var(--card-ink)] shadow-[var(--shadow)] ${
        padded ? 'p-4 sm:p-6' : 'px-2.5 pt-2.5 pb-1'
      }`}
    >
      {children}
    </div>
  );
}
