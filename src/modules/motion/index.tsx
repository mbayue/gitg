import { animate, motion, Reorder, type Transition } from 'motion/react';
import { Children, type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * The shared motion language: an entrance (fade and rise, staggered), a
 * list-reorder and a count-up number. Every animation moves only `opacity` and
 * `transform`, and every primitive renders its final state immediately when the
 * visitor prefers reduced motion. Hover and focus states stay in CSS.
 */

/** Matches the design reference's easing and a 240 ms entrance. */
export const MOTION_EASE = [0.22, 1, 0.36, 1] as const;
export const MOTION_TRANSITION: Transition = { duration: 0.32, ease: MOTION_EASE };

/** `true` when the visitor asked for less motion. Pure, so it is testable. */
export function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
}

/** Follows the preference live, starting from its current value. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    const query = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (query === undefined) return undefined;
    const onChange = (): void => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** The container's stagger: it passes the delay to each revealing child. */
export const entranceContainer = (stagger: number, delay = 0): Transition => ({
  staggerChildren: stagger,
  delayChildren: delay,
});

/**
 * A revealing child's hidden and visible states, opacity and transform only.
 * Once at rest the transform is removed, so a finished entrance leaves no
 * compositor layer per row behind: dozens of idle layers over the repainting
 * sky made fast scrolling drop tiles and flash the page background.
 */
export const revealStates = {
  hidden: { opacity: 0, transform: 'translateY(12px)' },
  visible: { opacity: 1, transform: 'translateY(0px)', transitionEnd: { transform: 'none' } },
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
    <motion.div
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
    </motion.div>
  );
}

/** One staggered item inside `MotionEntrance`. */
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
    <motion.div className={className} variants={revealStates} transition={MOTION_TRANSITION}>
      {children}
    </motion.div>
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
    <motion.tbody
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
    </motion.tbody>
  );
}

/** One row inside a `MotionTableBody`. */
export function MotionTableRow({ children }: { readonly children: ReactNode }): ReactNode {
  const reduced = useReducedMotion();
  if (reduced) return <tr>{children}</tr>;
  return (
    <motion.tr variants={revealStates} transition={MOTION_TRANSITION}>
      {children}
    </motion.tr>
  );
}

interface MotionListProps<T> {
  readonly values: readonly T[];
  readonly onReorder: (values: T[]) => void;
  readonly children: ReactNode;
  readonly className?: string;
  readonly label: string;
}

/**
 * A reorderable list. Items are `MotionListItem`s; the reorder animates position
 * only, and reduced motion renders the same order without movement.
 */
export function MotionList<T>({
  values,
  onReorder,
  children,
  className,
  label,
}: MotionListProps<T>): ReactNode {
  return (
    <Reorder.Group
      as="ul"
      axis="y"
      values={values as T[]}
      onReorder={onReorder}
      className={className}
      aria-label={label}
    >
      {children}
    </Reorder.Group>
  );
}

/** One draggable row of a `MotionList`. */
export function MotionListItem<T>({
  value,
  children,
  className,
}: {
  readonly value: T;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactNode {
  const reduced = useReducedMotion();
  if (reduced) return <li className={className}>{children}</li>;
  return (
    <Reorder.Item
      as="li"
      value={value}
      className={className}
      drag="y"
      transition={MOTION_TRANSITION}
    >
      {children}
    </Reorder.Item>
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
