import { type FormEvent, type ReactNode, useId, useMemo, useState } from 'react';
import { BloomFrame, COMPACT_QUERY, useMediaQuery } from '@/app/bloom-frame';
import { type Bloom, growPlainFlower } from '@/modules/bloom';
import { BloomCanvas, type Mood } from '@/modules/bloom/bloom-canvas';

const nothing = (): void => undefined;

/** One flower for every message, so going from one to the next does not grow it again. */
let plainFlower: Bloom | null = null;
export function usePlainFlower(): Bloom {
  return useMemo(() => {
    plainFlower ??= growPlainFlower();
    return plainFlower;
  }, []);
}

/** Flowers to look at. The words beside them say everything there is to know. */
export function Scenery({
  bloom,
  mood,
  label,
}: {
  readonly bloom: Bloom;
  readonly mood: Mood;
  readonly label: string;
}): ReactNode {
  return (
    <BloomCanvas
      bloom={bloom}
      place={bloom.root}
      file={null}
      found={null}
      picked={null}
      spread={null}
      dye={null}
      mood={mood}
      marked={null}
      label={label}
      compact={useMediaQuery(COMPACT_QUERY)}
      areaClassName="bloom-area"
      onOpenFlower={nothing}
      onOpenFile={nothing}
      onPointFile={nothing}
    />
  );
}

/** What a flower looks like when something is wrong, or has yet to begin. */
export const MOODS = {
  // The first petals are on their way.
  bud: {
    open: (around) => Math.max(0.2, 0.95 - Math.min(around, 1 - around) * 5),
    isFaded: false,
  },
  closed: { open: () => 0.32, isFaded: false },
  // Two sides that do not reach each other.
  apart: {
    open: (around) => (Math.abs((around % 0.5) - 0.25) < 0.13 ? 1 : 0.08),
    isFaded: false,
  },
  // As far as it came, but without the colours of one that is still growing.
  stopped: { open: (around) => (around < 0.46 ? 1 : 0.12), isFaded: true },
  wilted: { open: (_around, index) => 0.42 + 0.2 * Math.sin(index * 2.3), isFaded: true },
  faded: { open: () => 0.9, isFaded: true },
  bare: { open: (_around, index) => (index % 23 === 4 ? 1 : 0), isFaded: false },
} as const satisfies Readonly<Record<string, Mood>>;

const FLOWER_WORDS: Readonly<Record<keyof typeof MOODS, string>> = {
  bud: 'A flower in bud',
  closed: 'A closed flower',
  apart: 'A flower open on two sides only',
  stopped: 'A faded flower that is half open',
  wilted: 'A wilted flower',
  faded: 'A faded flower',
  bare: 'A flower with a few petals left',
};

/** One thing to say, what to do next, and a flower in the same mood. */
export function BloomMessage({
  heading,
  mood,
  children,
}: {
  readonly heading: ReactNode;
  readonly mood: keyof typeof MOODS;
  readonly children?: ReactNode;
}): ReactNode {
  const bloom = usePlainFlower();
  return (
    <BloomFrame>
      <Scenery bloom={bloom} mood={MOODS[mood]} label={FLOWER_WORDS[mood]} />
      <main id="main" tabIndex={-1} className="bloom-panel" data-message="">
        <h1 className="bloom-title">{heading}</h1>
        {children}
      </main>
    </BloomFrame>
  );
}

/** Asks for a GitHub token and hands it over once. It stays out of the address and of storage. */
export function TokenField({
  note,
  onUse,
}: {
  readonly note: ReactNode;
  readonly onUse: (token: string) => void;
}): ReactNode {
  const id = useId();
  const [value, setValue] = useState('');
  const token = value.trim();
  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (token === '') return;
    setValue('');
    onUse(token);
  }
  return (
    <div>
      <form className="bloom-field" onSubmit={onSubmit}>
        <label htmlFor={id} className="sr-only">
          GitHub token
        </label>
        <input
          id={id}
          name="token"
          type="password"
          value={value}
          placeholder="GitHub token"
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${id}-note`}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit" className="bloom-button" disabled={token === ''}>
          Use token
        </button>
      </form>
      <p id={`${id}-note`} className="home-note">
        {note}
      </p>
    </div>
  );
}
