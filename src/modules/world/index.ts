/**
 * Public entry point for the World UI module: the seeded layout, the camera
 * fit, the pure Sea chart painter, the 20 fps engine and the fixed question
 * templates gitg answers without a model call.
 */

export {
  cameraSettled,
  easeCamera,
  fitCamera,
  projectIsland,
  WORLD_BASE_SCALE,
  WORLD_CAMERA_GLIDE_MS,
  WORLD_MAX_ZOOM,
  WORLD_MIN_ZOOM,
  type WorldCamera,
  type WorldProjectedPoint,
  type WorldRect,
  type WorldViewport,
  worldBaseScale,
  worldFreeRect,
} from './camera';
export {
  createWorldEngine,
  WORLD_SCENE_SUMMARY,
  type WorldBridgeRef,
  type WorldEngine,
  type WorldEngineOptions,
  type WorldFrameInfo,
  type WorldFrameIsland,
  type WorldScene,
} from './engine';
export {
  hashKey,
  layoutWorld,
  mostConnectedIsland,
  type WorldLayoutItem,
} from './layout';
export {
  type Rgb,
  renderWorldFrame,
  type WorldFrameInput,
  type WorldPaintBridge,
  type WorldPaintIsland,
  type WorldPalette,
  worldPalette,
} from './paint';
export {
  findIslandLoose,
  resolveStage,
  stageDirectionsFromResult,
  WORLD_LARGEST_ISLANDS,
  type WorldFocus,
  type WorldFocusDirection,
  type WorldHaze,
  type WorldStage,
  type WorldStageDirection,
} from './stage';
export {
  mostDependedOn,
  packageForIsland,
  programForTemplate,
  questionForTemplate,
  sceneForTemplate,
  starterTemplates,
  templateForIsland,
  type WorldQuestionKind,
  type WorldQuestionTemplate,
} from './templates';
