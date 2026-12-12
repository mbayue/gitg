/**
 * The sky module's public surface: the canvas that mounts behind every screen,
 * the decoration-only lift the screens nudge with analysis progress, and the
 * pure pieces the engine is built from.
 */

export type {
  SkyCanvasLike,
  SkyContextLike,
  SkyEngine,
  SkyEngineOptions,
  SkyImageDataLike,
  VisibilityLike,
} from './engine';
export { createSkyEngine, documentVisibility, SKY_FRAME_INTERVAL_MS } from './engine';
export {
  currentSkyLift,
  DEFAULT_SKY_LIFT,
  onSkyLift,
  SKY_LIFT_COMPLETE,
  SKY_LIFT_MIN_PROGRESS,
  setSkyLift,
  skyLiftForProgress,
} from './lift';
export type { SkyBody, SkyFrameInput, SkyStar, SkyTheme } from './palette';
export {
  createStarField,
  renderSkyFrame,
  SKY_PALETTES,
  skyBody,
  skyPixelSize,
} from './palette';
export { SkyCanvas } from './sky-canvas';
export { useSkyLift } from './use-sky-lift';
