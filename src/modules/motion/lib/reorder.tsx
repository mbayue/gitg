import { Reorder } from 'motion/react';
import type { ReactNode } from 'react';
import { MOTION_TRANSITION, useReducedMotion } from './preferences';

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
