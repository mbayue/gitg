export type SheetDetent = 'peek' | 'expanded';

const DRAG_THRESHOLD_PX = 36;
const FLICK_MIN_DELTA_PX = 8;
const FLICK_VELOCITY_PX_PER_MS = 0.11;

/** Returns the target detent when a sheet drag crosses the distance threshold. */
export function resolveSheetDragDetent(deltaY: number): SheetDetent | null {
  if (deltaY < -DRAG_THRESHOLD_PX) return 'expanded';
  if (deltaY > DRAG_THRESHOLD_PX) return 'peek';
  return null;
}

/** Returns the target detent when a pointer release has flick velocity above 0.11 px/ms. */
export function resolveSheetFlickDetent(deltaY: number, durationMs: number): SheetDetent | null {
  if (Math.abs(deltaY) <= FLICK_MIN_DELTA_PX) return null;
  const velocity = Math.abs(deltaY) / Math.max(1, durationMs);
  if (velocity <= FLICK_VELOCITY_PX_PER_MS) return null;
  return deltaY < 0 ? 'expanded' : 'peek';
}
