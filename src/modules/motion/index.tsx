import { animate, domAnimation, LazyMotion, m, type Transition } from 'motion/react';
import { Children, type ReactNode, useEffect, useRef, useState } from 'react';
import { MOTION_EASE, MOTION_TRANSITION, useReducedMotion } from './lib/preferences';

export {
  MOTION_EASE,
  MOTION_TRANSITION,
  prefersReducedMotion,
  useReducedMotion,
} from './lib/preferences';
export { MotionList, MotionListItem } from './lib/reorder';

/**
 * The shared motion language: an entrance (fade and rise, staggered), a
 * list-reorder and a count-up number. Every animation moves only `opacity` and
 * `transform`, and every primitive renders its final state immediately when the
 * visitor prefers reduced motion. Hover and focus states stay in CSS.
 */

/** The container's stagger: it passes the delay to each revealing child. */
export const entranceContainer = (stagger: number, delay = 0): Transition => ({
  staggerChildren: stagger,
  delayChildren: delay,
});

/** A revealing child's hidden and visible states, opacity and transform only. */
export const revealStates = {
  hidden: { opacity: 0, transform: 'translateY(12px)' },
  visible: { opacity: 1, transform: 'translateY(0px)' },
} as const;

interface EntranceProps {
  readonly children: ReactNode;
  readonly className?: string;
  readonly stagger?: number;
  readonly delay?: number;
}

/**
 * Wraps a screen's content so its `MotionReveal` children fade and rise in
 * order. Under reduced motion it is a plain element with no initial offset.
 */
export function MotionEntrance({
  children,
  className,
  stagger = 0.06,
  delay = 0,
}: EntranceProps): ReactNode {
  const reduced = useReducedMotion();
  if (reduced) return <div className={className}>{children}</div>;
  return (
    <LazyMotion features={domAnimation}>
      <m.div
        className={className}
        initial="hidden"
        animate="visible"
        variants={{
          hidden: {},
          visible: {
            transition: entranceContainer(cappedStagger(stagger, Children.count(children)), delay),
          },
        }}
      >
        {children}
      </m.div>
    </LazyMotion>
  );
}

/** One staggered item inside `MotionEntrance` (requires its `LazyMotion` boundary). */
export function MotionReveal({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}): ReactNode {
  const reduced = useReducedMotion();
  if (reduced) return <div className={className}>{children}</div>;
  return (
    <m.div className={className} variants={revealStates} transition={MOTION_TRANSITION}>
      {children}
    </m.div>
  );
}

/** The longest a whole row stagger may take, however many rows there are. */
const MAX_TOTAL_STAGGER_SECONDS = 0.6;

/** The per-row delay, shrunk so a long table never takes longer than the cap. */
export function cappedStagger(stagger: number, rows: number): number {
  if (rows <= 1) return stagger;
  return Math.min(stagger, MAX_TOTAL_STAGGER_SECONDS / rows);
}

/**
 * A table body whose rows rise in order. A `<tbody>` cannot be wrapped in the
 * block-level `MotionEntrance`, so the stagger lives on the body itself.
 */
export function MotionTableBody({
  children,
  stagger = 0.04,
  delay = 0.35,
}: {
  readonly children: ReactNode;
  readonly stagger?: number;
  readonly delay?: number;
}): ReactNode {
  const reduced = useReducedMotion();
  if (reduced) return <tbody>{children}</tbody>;
  return (
    <LazyMotion features={domAnimation}>
      <m.tbody
        initial="hidden"
        animate="visible"
        variants={{
          hidden: {},
          visible: {
            transition: entranceContainer(cappedStagger(stagger, Children.count(children)), delay),
          },
        }}
      >
        {children}
      </m.tbody>
    </LazyMotion>
  );
}

/** One row inside `MotionTableBody` (requires its `LazyMotion` boundary). */
export function MotionTableRow({ children }: { readonly children: ReactNode }): ReactNode {
  const reduced = useReducedMotion();
  if (reduced) return <tr>{children}</tr>;
  return (
    <m.tr variants={revealStates} transition={MOTION_TRANSITION}>
      {children}
    </m.tr>
  );
}

/**
 * A number that counts up to its final value. The final value is what is
 * rendered under reduced motion, and the first paint when motion is on is zero
 * so the count is never a lie about the outcome.
 */
export function CountUp({
  value,
  className,
  duration = 0.9,
}: {
  readonly value: number;
  readonly className?: string;
  readonly duration?: number;
}): ReactNode {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(reduced ? value : 0);
  // The animation's start value; a ref so a re-render never restarts it.
  const from = useRef(shown);

  useEffect(() => {
    if (reduced) {
      from.current = value;
      setShown(value);
      return undefined;
    }
    const controls = animate(from.current, value, {
      duration,
      ease: MOTION_EASE,
      onUpdate: (next) => {
        from.current = Math.round(next);
        setShown(from.current);
      },
    });
    return () => controls.stop();
  }, [value, reduced, duration]);

  return <span className={className}>{shown.toLocaleString()}</span>;
}
