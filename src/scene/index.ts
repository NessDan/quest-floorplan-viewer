export {
  INCH_TO_M,
  M_TO_INCH,
  WALKER_EYE_M,
  inToM,
  mToIn,
  formatFeetInches,
  createSceneMaterials,
  getSharedTexturePack,
  disposeSharedTexturePack,
  type SceneMaterialLibrary,
  type MaterialOpacityRecord,
} from './materials';

export {
  createStudioEnvironment,
  type StudioEnvironmentHandle,
} from './environment';

export { buildArchitecturalPlanGroup } from './architecturalBuilder';

export { buildCustomImagePlanGroup } from './imagePlanBuilder';

export {
  WALKER_HEIGHT_IN,
  WALKER_CORE_RADIUS_IN,
  WALKER_CORE_RADIUS_M,
  pointInPolygon,
  distPointToSegment,
  buildWalkColliders,
  resolveWalkStepMeters,
  snapToSafeWalkableMeters,
  getRoomSpawnPresetsMeters,
  queryWalkTelemetryMeters,
  type CarvedWallCollider,
  type CircleCollider,
  type ObbCollider,
  type WalkColliderSet,
} from './walkCollision';
