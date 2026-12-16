import type * as THREE from 'three';
import { LANDMARKS_BY_ID } from '../data/index';
import type {
  CalibrationLandmark,
  CalibrationPose,
  LandmarkId,
  SavedCalibrationState,
} from '../types';

export const CALIBRATION_STORAGE_KEY = 'qfp.calibration.v3';

const INCH_TO_METERS = 0.0254;
const EPSILON = 1e-6;

export interface LandmarkPointMeters {
  xM: number;
  zM: number;
}

export type LandmarkPointInput = LandmarkPointMeters | CalibrationLandmark;

export type WorldPoint3D =
  | { readonly x: number; readonly y: number; readonly z: number }
  | readonly [number, number, number];

export const DEFAULT_CALIBRATION_STATE: Readonly<SavedCalibrationState> = {
  mode: 'two-point',
  landmarkA: 'fireplace_center',
  landmarkB: 'walkout_door',
  pose: null,
  locked: false,
  hideExteriorWallsInAr: true,
  opacity: 0.88,
  depthOcclusion: false,
  wallHeightFt: 9,
};

const VALID_LANDMARK_IDS: ReadonlySet<LandmarkId> = new Set<LandmarkId>([
  'stairs_nw',
  'stairs_ne',
  'fireplace_center',
  'walkout_door',
  'sw_corner',
  'nw_mech_corner',
  'pole_furnace',
  'pole_fireplace',
]);

/** Wraps an angle in radians into (-PI, PI]. */
export function normalizeAngleRad(angleRad: number): number {
  let a = angleRad % (Math.PI * 2);
  if (a <= -Math.PI) a += Math.PI * 2;
  if (a > Math.PI) a -= Math.PI * 2;
  return Object.is(a, -0) ? 0 : a;
}

/** Converts either a CalibrationLandmark (inches) or a { xM, zM } meter point into canonical meters. */
export function landmarkToMeters(input: LandmarkPointInput): LandmarkPointMeters {
  if ('xM' in input && 'zM' in input) {
    return { xM: input.xM, zM: input.zM };
  }
  return {
    xM: input.xIn * INCH_TO_METERS,
    zM: input.yIn * INCH_TO_METERS,
  };
}

/** Looks up a built-in physical landmark by ID in canonical meters. */
export function getLandmarkMeters(id: LandmarkId): LandmarkPointMeters {
  const lm = LANDMARKS_BY_ID[id] ?? LANDMARKS_BY_ID.fireplace_center;
  return landmarkToMeters(lm);
}

function unpackWorldPoint(pt: WorldPoint3D): [number, number, number] {
  if (Array.isArray(pt)) {
    return [pt[0], pt[1], pt[2]];
  }
  const v = pt as { readonly x: number; readonly y: number; readonly z: number };
  return [v.x, v.y, v.z];
}

/**
 * Forward-transforms a plan-local point in meters (xM, yM, zM) using Three.js right-handed
 * Y-up rotation convention:
 *   x' = scale * ( x * cos(ry) + z * sin(ry)) + px
 *   y' = scale * y + py
 *   z' = scale * (-x * sin(ry) + z * cos(ry)) + pz
 */
export function transformPlanPointByPose(
  pt: { readonly xM: number; readonly yM?: number; readonly zM: number },
  pose: CalibrationPose,
): [number, number, number] {
  const s = Number.isFinite(pose.scale) && pose.scale > 0 ? pose.scale : 1;
  const cos = Math.cos(pose.rotationY);
  const sin = Math.sin(pose.rotationY);
  const yLocal = pt.yM ?? 0;
  return [
    s * (pt.xM * cos + pt.zM * sin) + pose.position[0],
    s * yLocal + pose.position[1],
    s * (-pt.xM * sin + pt.zM * cos) + pose.position[2],
  ];
}

/**
 * Inverse-transforms a world-space point (x, y, z) back into plan-local meter space (xM, yM, zM).
 */
export function inverseTransformWorldPointByPose(
  worldPt: WorldPoint3D,
  pose: CalibrationPose,
): [number, number, number] {
  const [wx, wy, wz] = unpackWorldPoint(worldPt);
  const s = Number.isFinite(pose.scale) && pose.scale > 0 ? pose.scale : 1;
  const invS = 1 / s;
  const dx = (wx - pose.position[0]) * invS;
  const dy = (wy - pose.position[1]) * invS;
  const dz = (wz - pose.position[2]) * invS;
  const cos = Math.cos(pose.rotationY);
  const sin = Math.sin(pose.rotationY);
  // Inverse of Ry(theta) is Ry(-theta):
  //   x =  dx * cos - dz * sin
  //   z =  dx * sin + dz * cos
  return [dx * cos - dz * sin, dy, dx * sin + dz * cos];
}

/**
 * Computes an exact 1-point rigid floor calibration pose pinning `landmarkA` to `worldHitA`
 * at the requested yaw `rotationY` and physical `scale` (defaults to true 1.000 meter scale).
 */
export function solveOnePointCalibration(
  landmarkA: LandmarkPointInput,
  worldHitA: WorldPoint3D,
  rotationY = 0,
  scale = 1.0,
): CalibrationPose {
  const a = landmarkToMeters(landmarkA);
  const [wax, way, waz] = unpackWorldPoint(worldHitA);
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1.0;
  const ry = normalizeAngleRad(Number.isFinite(rotationY) ? rotationY : 0);
  const cos = Math.cos(ry);
  const sin = Math.sin(ry);

  const px = wax - safeScale * (a.xM * cos + a.zM * sin);
  const py = way;
  const pz = waz - safeScale * (-a.xM * sin + a.zM * cos);

  return {
    position: [px, py, pz],
    rotationY: ry,
    scale: safeScale,
    errorMeters: 0,
  };
}

/**
 * Exact 2-Point Physical Landmark Calibration Solver (true 1:1 physical scale = 1.000).
 *
 * Aligns canonical plan vector (landmarkB - landmarkA) to real-world floor vector
 * (worldHitB - worldHitA) in the XZ plane under Three.js Y-up right-handed rotation:
 *   x' =  x * cos(ry) + z * sin(ry) + px
 *   z' = -x * sin(ry) + z * cos(ry) + pz
 *
 * Guarantees:
 * - transform(landmarkA) == worldHitA identically (to IEEE-754 floating precision)
 * - transform(landmarkB) lies on the exact ray from worldHitA through worldHitB
 * - scale is strictly locked to 1.000 (unless caller explicitly passes customScale for 2D images)
 * - errorMeters = |distWorldXZ - distPlanXZ * scale|
 */
export function solveTwoPointCalibration(
  landmarkA: LandmarkPointInput,
  landmarkB: LandmarkPointInput,
  worldHitA: WorldPoint3D,
  worldHitB: WorldPoint3D,
  customScale = 1.0,
): CalibrationPose {
  const a = landmarkToMeters(landmarkA);
  const b = landmarkToMeters(landmarkB);
  const [wax, way, waz] = unpackWorldPoint(worldHitA);
  const [wbx, , wbz] = unpackWorldPoint(worldHitB);

  const lx = b.xM - a.xM;
  const lz = b.zM - a.zM;
  const distPlan = Math.hypot(lx, lz);

  const wx = wbx - wax;
  const wz = wbz - waz;
  const distWorld = Math.hypot(wx, wz);

  const scale = Number.isFinite(customScale) && customScale > 0 ? customScale : 1.0;

  if (distPlan < EPSILON || distWorld < EPSILON) {
    const fallback = solveOnePointCalibration(a, [wax, way, waz], 0, scale);
    return {
      ...fallback,
      errorMeters: Math.abs(distWorld - distPlan * scale),
    };
  }

  // Solve:
  //   lx * cos(ry) + lz * sin(ry) = (distPlan / distWorld) * wx
  //  -lx * sin(ry) + lz * cos(ry) = (distPlan / distWorld) * wz
  // => cos(ry) proportional to (lx * wx + lz * wz)
  // => sin(ry) proportional to (lz * wx - lx * wz)
  const cosPart = lx * wx + lz * wz;
  const sinPart = lz * wx - lx * wz;
  const rotationY = normalizeAngleRad(Math.atan2(sinPart, cosPart));

  const cos = Math.cos(rotationY);
  const sin = Math.sin(rotationY);

  const px = wax - scale * (a.xM * cos + a.zM * sin);
  const py = way;
  const pz = waz - scale * (-a.xM * sin + a.zM * cos);

  return {
    position: [px, py, pz],
    rotationY,
    scale,
    errorMeters: Math.abs(distWorld - distPlan * scale),
  };
}

/**
 * Rotates an existing calibration pose around a fixed physical landmark (keeping that landmark
 * pinned to its exact world spot while fine-tuning yaw).
 */
export function rotateCalibrationPoseAroundLandmark(
  pose: CalibrationPose,
  landmark: LandmarkPointInput,
  deltaYawRad: number,
): CalibrationPose {
  const lm = landmarkToMeters(landmark);
  const pinnedWorld = transformPlanPointByPose(lm, pose);
  const updated = solveOnePointCalibration(lm, pinnedWorld, pose.rotationY + deltaYawRad, pose.scale);
  return {
    ...updated,
    errorMeters: pose.errorMeters,
  };
}

/**
 * Scales an existing calibration pose around a fixed pivot landmark (used in Custom 2D Image mode).
 */
export function scaleCalibrationPoseAroundLandmark(
  pose: CalibrationPose,
  landmark: LandmarkPointInput,
  newScale: number,
): CalibrationPose {
  const lm = landmarkToMeters(landmark);
  const pinnedWorld = transformPlanPointByPose(lm, pose);
  const clampedScale = Math.max(0.05, Math.min(120, newScale));
  const updated = solveOnePointCalibration(lm, pinnedWorld, pose.rotationY, clampedScale);
  return {
    ...updated,
    errorMeters: pose.errorMeters,
  };
}

/** Translates an existing calibration pose in world space by (dx, dy, dz) meters. */
export function nudgeCalibrationPose(
  pose: CalibrationPose,
  dx: number,
  dy: number,
  dz: number,
): CalibrationPose {
  return {
    position: [pose.position[0] + dx, pose.position[1] + dy, pose.position[2] + dz],
    rotationY: pose.rotationY,
    scale: pose.scale,
    errorMeters: pose.errorMeters,
  };
}

/**
 * Applies a CalibrationPose directly to a Three.js Object3D / Group anchor.
 * Passing null resets the group cleanly back to canonical identity (desktop/VR world origin).
 */
export function applyCalibrationPoseToGroup(
  group: THREE.Object3D,
  pose: CalibrationPose | null,
): void {
  if (!pose) {
    group.position.set(0, 0, 0);
    group.rotation.order = 'YXZ';
    group.rotation.set(0, 0, 0);
    group.scale.setScalar(1);
    group.updateMatrixWorld(true);
    return;
  }

  const s = Number.isFinite(pose.scale) && pose.scale > 0 ? pose.scale : 1;
  group.position.set(pose.position[0], pose.position[1], pose.position[2]);
  group.rotation.order = 'YXZ';
  group.rotation.set(0, pose.rotationY, 0);
  group.scale.setScalar(s);
  group.updateMatrixWorld(true);
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage access blocked (private mode / sandboxed iframe)
  }
  return null;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function sanitizePose(raw: unknown): CalibrationPose | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.position) || obj.position.length !== 3) return null;
  const [px, py, pz] = obj.position;
  if (!isFiniteNum(px) || !isFiniteNum(py) || !isFiniteNum(pz)) return null;
  if (!isFiniteNum(obj.rotationY)) return null;
  const scale = isFiniteNum(obj.scale) && obj.scale > 0 ? obj.scale : 1.0;
  const errorMeters = isFiniteNum(obj.errorMeters) && obj.errorMeters >= 0 ? obj.errorMeters : 0;
  return {
    position: [px, py, pz],
    rotationY: normalizeAngleRad(obj.rotationY),
    scale,
    errorMeters,
  };
}

function sanitizeLandmarkId(raw: unknown, fallback: LandmarkId): LandmarkId {
  if (typeof raw === 'string' && VALID_LANDMARK_IDS.has(raw as LandmarkId)) {
    return raw as LandmarkId;
  }
  return fallback;
}

/**
 * Loads persisted Quest calibration & AR preferences from localStorage ('qfp.calibration.v3').
 * Always returns a complete, sanitized SavedCalibrationState with safe defaults.
 */
export function loadSavedCalibration(
  storageOverride?: Pick<Storage, 'getItem'> | null,
): SavedCalibrationState {
  const base: SavedCalibrationState = {
    ...DEFAULT_CALIBRATION_STATE,
    pose: null,
  };

  const storage = storageOverride === undefined ? getSafeStorage() : storageOverride;
  if (!storage) return base;

  try {
    const rawText = storage.getItem(CALIBRATION_STORAGE_KEY);
    if (!rawText) return base;
    const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return base;

    const mode = parsed.mode === 'one-point' ? 'one-point' : 'two-point';
    const landmarkA = sanitizeLandmarkId(parsed.landmarkA, base.landmarkA);
    let landmarkB = sanitizeLandmarkId(parsed.landmarkB, base.landmarkB);
    if (landmarkB === landmarkA) {
      landmarkB = landmarkA === 'fireplace_center' ? 'walkout_door' : 'fireplace_center';
    }

    const pose = sanitizePose(parsed.pose);
    const locked = typeof parsed.locked === 'boolean' ? parsed.locked && pose !== null : false;
    const hideExteriorWallsInAr =
      typeof parsed.hideExteriorWallsInAr === 'boolean'
        ? parsed.hideExteriorWallsInAr
        : base.hideExteriorWallsInAr;
    const opacity = isFiniteNum(parsed.opacity)
      ? Math.max(0.1, Math.min(1.0, parsed.opacity))
      : base.opacity;
    const depthOcclusion =
      typeof parsed.depthOcclusion === 'boolean' ? parsed.depthOcclusion : base.depthOcclusion;
    const wallHeightFt = isFiniteNum(parsed.wallHeightFt)
      ? Math.max(4, Math.min(16, parsed.wallHeightFt))
      : base.wallHeightFt;

    return {
      mode,
      landmarkA,
      landmarkB,
      pose,
      locked,
      hideExteriorWallsInAr,
      opacity,
      depthOcclusion,
      wallHeightFt,
    };
  } catch {
    return base;
  }
}

/**
 * Persists calibration pose and AR preferences under 'qfp.calibration.v3'.
 * Never throws if localStorage is unavailable or full.
 */
export function saveCalibration(
  state: SavedCalibrationState,
  storageOverride?: Pick<Storage, 'setItem'> | null,
): boolean {
  const storage = storageOverride === undefined ? getSafeStorage() : storageOverride;
  if (!storage) return false;
  try {
    storage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
