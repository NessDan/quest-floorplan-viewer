import * as THREE from 'three';
import { LANDMARKS_BY_ID } from '../data/index';
import { WALKER_EYE_M } from '../scene/materials';
import {
  getRoomSpawnPresetsMeters,
  queryWalkTelemetryMeters,
  resolveWalkStepMeters,
  snapToSafeWalkableMeters,
} from '../scene/walkCollision';
import type {
  BasementShell,
  CalibrationPose,
  FloorPlan,
  RoomTeleportPreset,
  SavedCalibrationState,
  ViewStyleMode,
  WalkTelemetry,
  XrCapabilityStatus,
} from '../types';
import {
  applyCalibrationPoseToGroup,
  getLandmarkMeters,
  inverseTransformWorldPointByPose,
  loadSavedCalibration,
  normalizeAngleRad,
  nudgeCalibrationPose,
  rotateCalibrationPoseAroundLandmark,
  saveCalibration,
  scaleCalibrationPoseAroundLandmark,
  solveOnePointCalibration,
  solveTwoPointCalibration,
} from './xrCalibration';
import { type SpatialMenuAction, XrSpatialMenu } from './xrSpatialMenu';

export interface XrSessionCallbacks {
  onSessionModeChange?: (mode: 'none' | 'ar' | 'vr', status: XrCapabilityStatus) => void;
  onSelectPlan?: (planId: string) => void;
  onPrevPlan?: () => void;
  onNextPlan?: () => void;
  onFlipAB?: () => void;
  onViewStyleChange?: (mode: ViewStyleMode) => void;
  onHideExteriorWallsChange?: (hide: boolean) => void;
  onOpacityChange?: (opacity: number) => void;
  onCalibrationChange?: (state: SavedCalibrationState) => void;
  onDepthOcclusionChange?: (enabled: boolean, supported: boolean) => void;
  onToast?: (message: string, tone?: 'info' | 'ok' | 'warn') => void;
}

export interface XrSessionControllerOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  planAnchorGroup: THREE.Group;
  initialCalibration?: SavedCalibrationState;
  callbacks?: XrSessionCallbacks;
}

export interface XrPlanContext {
  shell: BasementShell;
  plans: readonly FloorPlan[];
  activePlan: FloorPlan | null;
  previousPlanId: string | null;
  isCustomImageMode: boolean;
  roomPresets: readonly RoomTeleportPreset[];
  viewStyle: ViewStyleMode;
  hideExteriorWalls?: boolean;
}

type ExtendedXrSessionInit = XRSessionInit & {
  depthSensing?: {
    usagePreference: ('cpu-optimized' | 'gpu-optimized')[];
    dataFormatPreference: ('luminance-alpha' | 'float32')[];
  };
};

type SessionWithEnabledFeatures = XRSession & {
  enabledFeatures?: readonly string[];
};

const VIEW_CYCLE_ORDER: readonly ViewStyleMode[] = ['full', 'cutaway', 'blueprint', 'xray'];
const STICK_DEADZONE = 0.16;
const SNAP_TURN_RAD = Math.PI / 6; // 30 degrees
const SNAP_TRIGGER_THRESH = 0.65;
const SNAP_RELEASE_THRESH = 0.25;
const VR_WALK_SPEED_MPS = 1.95;
const VR_TELEPORT_SPEED = 6.2;
const VR_TELEPORT_GRAVITY = -9.8;
const VR_TELEPORT_MAX_DIST_M = 12.5;
const VR_ARC_SEGMENTS = 28;
const AR_FLOOR_LIFT_M = 0.004;

function applyDeadzone(v: number): number {
  const abs = Math.abs(v);
  if (abs < STICK_DEADZONE) return 0;
  return (Math.sign(v) * (abs - STICK_DEADZONE)) / (1 - STICK_DEADZONE);
}

function readStickAxes(gp: Gamepad | null): [number, number] {
  if (!gp || !gp.axes) return [0, 0];
  if (gp.axes.length >= 4) {
    return [gp.axes[2] ?? 0, gp.axes[3] ?? 0];
  }
  if (gp.axes.length >= 2) {
    return [gp.axes[0] ?? 0, gp.axes[1] ?? 0];
  }
  return [0, 0];
}

function drawPillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/**
 * Complete WebXR Session Manager supporting BOTH Meta Quest 3 Mixed Reality (`immersive-ar`)
 * and Full 3D Immersion (`immersive-vr`), 2-Point Physical Landmark Calibration,
 * Interactive 3D Floating Spatial Menu, Collision-Aware VR Walking, 30° Snap-Turn,
 * and Parabolic Floor Teleportation.
 */
export class XrSessionController {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly planAnchorGroup: THREE.Group;
  private readonly callbacks: XrSessionCallbacks;

  private calibrationState: SavedCalibrationState;
  private activeMode: 'none' | 'ar' | 'vr' = 'none';
  private arSupported = false;
  private vrSupported = false;
  private session: XRSession | null = null;
  private hitTestSource: XRHitTestSource | null = null;
  private depthOcclusionSupported = false;
  private depthOcclusionActive = false;

  // Plan & scene context
  private shell: BasementShell | null = null;
  private plans: readonly FloorPlan[] = [];
  private activePlan: FloorPlan | null = null;
  private previousPlanId: string | null = null;
  private isCustomImageMode = false;
  private roomPresets: readonly RoomTeleportPreset[] = [];
  private viewStyle: ViewStyleMode = 'full';
  private hideExteriorWalls = true;

  // XR rig & controllers
  private readonly xrRoot: THREE.Group;
  private readonly vrRig: THREE.Group;
  private readonly controllers: [THREE.XRTargetRaySpace, THREE.XRTargetRaySpace];
  private readonly grips: [THREE.XRGripSpace, THREE.XRGripSpace];
  private readonly controllerHandedness: [XRHandedness | null, XRHandedness | null] = [null, null];
  private readonly gripVisuals: THREE.Mesh[] = [];

  // Visual overlays
  private readonly spatialMenu: XrSpatialMenu;
  private readonly rightLaser: THREE.Line;
  private readonly leftLaser: THREE.Line;
  private readonly menuHitDot: THREE.Mesh;
  private readonly arReticle: THREE.Group;
  private readonly arReticleOuterMat: THREE.MeshBasicMaterial;
  private readonly pointAMarker: THREE.Group;
  private readonly calibrationBaseline: THREE.Line;
  private readonly vrArcLine: THREE.Line;
  private readonly vrArcMat: THREE.LineBasicMaterial;
  private readonly vrLandingRing: THREE.Group;
  private readonly statusHudMesh: THREE.Mesh;
  private readonly statusHudCanvas: HTMLCanvasElement;
  private readonly statusHudCtx: CanvasRenderingContext2D;
  private readonly statusHudTex: THREE.CanvasTexture;

  // Calibration interaction state (AR)
  private detectedFloorY = 0;
  private pendingWorldHitA: THREE.Vector3 | null = null;
  private reticleHitPos: THREE.Vector3 | null = null;
  private customImagePose: CalibrationPose | null = null;
  private customImageLocked = false;
  private customPreviewScale = 1.0;

  // VR locomotion & teleport state
  private snapTurnReady = true;
  private vrTeleportTarget: THREE.Vector3 | null = null;
  private vrTeleportTriggerHeld = false;
  private vrLowHeadFrames = 0;
  private vrPresetCycleIdx = 0;
  private lastTelemetry: WalkTelemetry | null = null;
  private telemetryTimer = 0;

  // Input button edge detection & HUD state
  private prevBtn = { a: false, b: false, x: false, y: false };
  private flashText = '';
  private flashTimer = 0;
  private hudDirty = true;
  private calibrationSaveTimer = 0;
  private calibrationDirtyForSave = false;
  private disposed = false;

  // Saved pre-XR desktop state for clean restore on session end
  private savedCamParent: THREE.Object3D | null = null;
  private readonly savedCamPos = new THREE.Vector3();
  private readonly savedCamQuat = new THREE.Quaternion();
  private savedCamFov = 46;
  private readonly savedClearColor = new THREE.Color(0x0a0a09);
  private savedClearAlpha = 1;
  private savedSceneBg: THREE.Color | THREE.Texture | THREE.CubeTexture | null = null;

  // Bound listener references
  private readonly onSessionEndBound: () => void;
  private readonly controllerListeners: {
    ctrl: THREE.XRTargetRaySpace;
    onConnected: (e: { data: XRInputSource }) => void;
    onDisconnected: () => void;
    onSelectStart: () => void;
    onSelectEnd: () => void;
    onSelect: () => void;
  }[] = [];

  // Scratch objects to keep frame allocations near zero
  private readonly raycaster = new THREE.Raycaster();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpHeadPos = new THREE.Vector3();
  private readonly tmpHeadQuat = new THREE.Quaternion();
  private readonly tmpHitVec = new THREE.Vector3();

  constructor(options: XrSessionControllerOptions) {
    this.renderer = options.renderer;
    this.scene = options.scene;
    this.camera = options.camera;
    this.planAnchorGroup = options.planAnchorGroup;
    this.callbacks = options.callbacks ?? {};
    this.calibrationState = options.initialCalibration
      ? { ...options.initialCalibration }
      : loadSavedCalibration();
    this.hideExteriorWalls = this.calibrationState.hideExteriorWallsInAr;

    this.renderer.xr.enabled = true;

    this.xrRoot = new THREE.Group();
    this.xrRoot.name = 'XrSessionOverlayRoot';
    this.xrRoot.visible = false;
    this.scene.add(this.xrRoot);

    this.vrRig = new THREE.Group();
    this.vrRig.name = 'XrUserRig';

    this.controllers = [
      this.renderer.xr.getController(0),
      this.renderer.xr.getController(1),
    ];
    this.grips = [
      this.renderer.xr.getControllerGrip(0),
      this.renderer.xr.getControllerGrip(1),
    ];

    // Minimal low-poly controller grip markers so hands/controllers are clearly grounded in VR
    for (let i = 0; i < 2; i += 1) {
      const nubGeo = new THREE.CylinderGeometry(0.014, 0.022, 0.095, 12);
      nubGeo.rotateX(Math.PI * 0.35);
      const nubMat = new THREE.MeshStandardMaterial({
        color: 0x1a1a18,
        roughness: 0.45,
        metalness: 0.35,
        emissive: i === 0 ? 0x261a06 : 0x07202b,
        emissiveIntensity: 0.6,
      });
      const nub = new THREE.Mesh(nubGeo, nubMat);
      nub.visible = false;
      this.grips[i].add(nub);
      this.gripVisuals.push(nub);
    }

    // Build Interactive 3D Floating Spatial Menu
    this.spatialMenu = new XrSpatialMenu(this.buildMenuState());
    this.xrRoot.add(this.spatialMenu.root);

    // Laser pointer beams
    this.rightLaser = this.createLaserLine(0x4cc9f0);
    this.leftLaser = this.createLaserLine(0x4cc9f0);
    this.xrRoot.add(this.rightLaser, this.leftLaser);

    // Spatial menu hit dot cursor
    this.menuHitDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.008, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0xe5a93c, toneMapped: false, depthTest: false }),
    );
    this.menuHitDot.renderOrder = 30;
    this.menuHitDot.visible = false;
    this.xrRoot.add(this.menuHitDot);

    // AR floor reticle (architectural double ring + crosshair)
    this.arReticle = new THREE.Group();
    this.arReticleOuterMat = new THREE.MeshBasicMaterial({
      color: 0xe5a93c,
      side: THREE.DoubleSide,
      toneMapped: false,
      transparent: true,
      opacity: 0.94,
    });
    const outerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.085, 0.112, 48).rotateX(-Math.PI / 2),
      this.arReticleOuterMat,
    );
    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.018, 0.028, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false }),
    );
    const crossGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.14, 0.002, 0),
      new THREE.Vector3(0.14, 0.002, 0),
      new THREE.Vector3(0, 0.002, -0.14),
      new THREE.Vector3(0, 0.002, 0.14),
    ]);
    const crossLines = new THREE.LineSegments(
      crossGeo,
      new THREE.LineBasicMaterial({ color: 0xe5a93c, transparent: true, opacity: 0.8 }),
    );
    this.arReticle.add(outerRing, innerRing, crossLines);
    this.arReticle.visible = false;
    this.xrRoot.add(this.arReticle);

    // AR Point A placed beacon marker (emerald pin + ring)
    this.pointAMarker = new THREE.Group();
    const pinRing = new THREE.Mesh(
      new THREE.RingGeometry(0.06, 0.095, 36).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x3dd68c, side: THREE.DoubleSide, toneMapped: false }),
    );
    const pinStem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.006, 0.006, 0.42, 12),
      new THREE.MeshBasicMaterial({
        color: 0x3dd68c,
        transparent: true,
        opacity: 0.85,
        toneMapped: false,
      }),
    );
    pinStem.position.y = 0.21;
    const pinOrb = new THREE.Mesh(
      new THREE.SphereGeometry(0.026, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0x3dd68c, toneMapped: false }),
    );
    pinOrb.position.y = 0.43;
    this.pointAMarker.add(pinRing, pinStem, pinOrb);
    this.pointAMarker.visible = false;
    this.xrRoot.add(this.pointAMarker);

    // Live baseline vector connecting Point A -> Point B reticle during 2-point calibration
    const baseGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.015, 0),
      new THREE.Vector3(0, 0.015, 0),
    ]);
    this.calibrationBaseline = new THREE.Line(
      baseGeo,
      new THREE.LineBasicMaterial({
        color: 0x4cc9f0,
        transparent: true,
        opacity: 0.85,
      }),
    );
    this.calibrationBaseline.visible = false;
    this.calibrationBaseline.frustumCulled = false;
    this.xrRoot.add(this.calibrationBaseline);

    // VR parabolic teleport arc + glowing landing ring
    const arcPositions = new Float32Array((VR_ARC_SEGMENTS + 1) * 3);
    const arcGeo = new THREE.BufferGeometry();
    arcGeo.setAttribute('position', new THREE.BufferAttribute(arcPositions, 3));
    this.vrArcMat = new THREE.LineBasicMaterial({
      color: 0x4cc9f0,
      transparent: true,
      opacity: 0.78,
    });
    this.vrArcLine = new THREE.Line(arcGeo, this.vrArcMat);
    this.vrArcLine.visible = false;
    this.vrArcLine.frustumCulled = false;
    this.xrRoot.add(this.vrArcLine);

    this.vrLandingRing = new THREE.Group();
    const tpOuter = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.28, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0x3dd68c,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        toneMapped: false,
      }),
    );
    const tpInner = new THREE.Mesh(
      new THREE.CircleGeometry(0.18, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0x3dd68c,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.2,
        toneMapped: false,
      }),
    );
    this.vrLandingRing.add(tpOuter, tpInner);
    this.vrLandingRing.visible = false;
    this.xrRoot.add(this.vrLandingRing);

    // Subtle non-intrusive compact status pill HUD (shown only when spatial menu is hidden)
    this.statusHudCanvas = document.createElement('canvas');
    this.statusHudCanvas.width = 640;
    this.statusHudCanvas.height = 112;
    const hudCtx = this.statusHudCanvas.getContext('2d');
    if (!hudCtx) {
      throw new Error('Failed to create 2D canvas context for XR status HUD.');
    }
    this.statusHudCtx = hudCtx;
    this.statusHudTex = new THREE.CanvasTexture(this.statusHudCanvas);
    this.statusHudTex.colorSpace = THREE.SRGBColorSpace;
    this.statusHudTex.minFilter = THREE.LinearFilter;
    this.statusHudTex.magFilter = THREE.LinearFilter;
    this.statusHudMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.38, 0.066),
      new THREE.MeshBasicMaterial({
        map: this.statusHudTex,
        transparent: true,
        toneMapped: false,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.statusHudMesh.renderOrder = 25;
    this.statusHudMesh.visible = false;
    this.xrRoot.add(this.statusHudMesh);

    this.onSessionEndBound = () => {
      this.cleanupSession();
    };

    this.bindControllerEvents();
  }

  private createLaserLine(colorHex: number): THREE.Line {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -4.5),
    ]);
    const mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.85,
    });
    const line = new THREE.Line(geo, mat);
    line.visible = false;
    line.frustumCulled = false;
    return line;
  }

  private bindControllerEvents(): void {
    for (let idx = 0; idx < 2; idx += 1) {
      const ctrl = this.controllers[idx];
      const onConnected = (e: { data: XRInputSource }) => {
        this.controllerHandedness[idx] = e.data?.handedness ?? null;
      };
      const onDisconnected = () => {
        this.controllerHandedness[idx] = null;
      };
      const onSelectStart = () => {
        if (this.activeMode === 'vr' && this.getHandedness(idx) === 'right') {
          this.vrTeleportTriggerHeld = true;
        }
      };
      const onSelectEnd = () => {
        if (this.getHandedness(idx) === 'right') {
          this.vrTeleportTriggerHeld = false;
        }
      };
      const onSelect = () => {
        this.handleControllerSelect(idx);
      };

      ctrl.addEventListener('connected', onConnected);
      ctrl.addEventListener('disconnected', onDisconnected);
      ctrl.addEventListener('selectstart', onSelectStart);
      ctrl.addEventListener('selectend', onSelectEnd);
      ctrl.addEventListener('select', onSelect);

      this.controllerListeners.push({
        ctrl,
        onConnected,
        onDisconnected,
        onSelectStart,
        onSelectEnd,
        onSelect,
      });
    }
  }

  private getHandedness(index: number): XRHandedness | null {
    return this.controllerHandedness[index] ?? null;
  }

  private getControllerByHand(hand: 'left' | 'right'): THREE.XRTargetRaySpace | null {
    for (let i = 0; i < 2; i += 1) {
      if (this.controllerHandedness[i] === hand) return this.controllers[i];
    }
    // Fallback if an emulator didn't tag handedness
    if (hand === 'right' && this.controllerHandedness[0] === null) return this.controllers[0];
    if (hand === 'left' && this.controllerHandedness[1] === null) return this.controllers[1];
    return null;
  }

  private getGamepadByHand(hand: 'left' | 'right'): Gamepad | null {
    const s = this.renderer.xr.getSession();
    if (!s) return null;
    for (const src of s.inputSources) {
      if (src.handedness === hand && src.gamepad) {
        return src.gamepad;
      }
    }
    return null;
  }

  public isPresenting(): boolean {
    return this.activeMode !== 'none';
  }

  public getActiveMode(): 'none' | 'ar' | 'vr' {
    return this.activeMode;
  }

  public getCapabilityStatus(): XrCapabilityStatus {
    let message: string;
    if (this.activeMode === 'ar') {
      message = 'Quest MR Active';
    } else if (this.activeMode === 'vr') {
      message = 'VR Immersion Active';
    } else if (this.arSupported && this.vrSupported) {
      message = 'Quest MR Ready';
    } else if (this.arSupported) {
      message = 'Quest MR Ready';
    } else if (this.vrSupported) {
      message = 'VR Ready';
    } else {
      message = 'Desktop 3D';
    }
    return {
      arSupported: this.arSupported,
      vrSupported: this.vrSupported,
      activeMode: this.activeMode,
      message,
    };
  }

  /**
   * Probes WebXR capabilities safely across Quest Browser, desktop VR, WebXR emulators,
   * and standard desktop/mobile browsers without throwing or rejecting.
   */
  public async queryCapabilities(): Promise<XrCapabilityStatus> {
    if (
      typeof navigator === 'undefined' ||
      !('xr' in navigator) ||
      !navigator.xr ||
      typeof navigator.xr.isSessionSupported !== 'function'
    ) {
      this.arSupported = false;
      this.vrSupported = false;
      return this.getCapabilityStatus();
    }

    const xr = navigator.xr;
    const [arOk, vrOk] = await Promise.all([
      xr.isSessionSupported('immersive-ar').catch(() => false),
      xr.isSessionSupported('immersive-vr').catch(() => false),
    ]);

    this.arSupported = Boolean(arOk);
    this.vrSupported = Boolean(vrOk);
    return this.getCapabilityStatus();
  }

  /**
   * Updates plan context.
   * CRITICAL INVARIANT: Switching between ANY of the 15 built-in plans NEVER modifies or resets
   * CalibrationPose! The anchor stays rock-solid on the real floor while plans hot-swap around you.
   */
  public setPlanContext(ctx: XrPlanContext): void {
    this.shell = ctx.shell;
    this.plans = ctx.plans;
    this.activePlan = ctx.activePlan;
    this.previousPlanId = ctx.previousPlanId;
    this.isCustomImageMode = ctx.isCustomImageMode;
    this.roomPresets = ctx.roomPresets;
    this.viewStyle = ctx.viewStyle;
    if (typeof ctx.hideExteriorWalls === 'boolean') {
      this.hideExteriorWalls = ctx.hideExteriorWalls;
    }

    // In AR mode: re-apply exact active pose without ever modifying or clearing the saved 2-pt pose
    if (this.activeMode === 'ar') {
      const poseToApply = this.isCustomImageMode
        ? this.customImagePose
        : this.calibrationState.pose;
      if (poseToApply) {
        applyCalibrationPoseToGroup(this.planAnchorGroup, poseToApply);
        this.planAnchorGroup.visible = true;
      } else {
        this.planAnchorGroup.visible = false;
      }
    }

    // In VR mode: keep the standing user out of any newly spawned wall/cabinet!
    if (this.activeMode === 'vr' && this.shell && this.activePlan && !this.isCustomImageMode) {
      const xrCam = this.renderer.xr.getCamera();
      xrCam.getWorldPosition(this.tmpHeadPos);
      const safe = snapToSafeWalkableMeters(
        this.shell,
        this.activePlan,
        this.tmpHeadPos.x,
        this.tmpHeadPos.z,
      );
      const dx = safe.xM - this.tmpHeadPos.x;
      const dz = safe.zM - this.tmpHeadPos.z;
      if (Math.hypot(dx, dz) > 0.04) {
        this.vrRig.position.x += dx;
        this.vrRig.position.z += dz;
      }
      this.lastTelemetry = queryWalkTelemetryMeters(
        this.shell,
        this.activePlan,
        safe.xM,
        safe.zM,
      );
    }

    this.hudDirty = true;
    this.spatialMenu.setState(this.buildMenuState());
  }

  public getCalibrationState(): SavedCalibrationState {
    return {
      ...this.calibrationState,
      pose: this.calibrationState.pose ? { ...this.calibrationState.pose } : null,
    };
  }

  public updateCalibrationState(patch: Partial<SavedCalibrationState>): SavedCalibrationState {
    const next: SavedCalibrationState = {
      ...this.calibrationState,
      ...patch,
    };
    if (next.landmarkA === next.landmarkB) {
      next.landmarkB = next.landmarkA === 'fireplace_center' ? 'stairs_nw' : 'fireplace_center';
    }
    next.opacity = Math.max(0.1, Math.min(1.0, next.opacity));
    if (!next.pose) {
      next.locked = false;
    }

    const prevHideExt = this.calibrationState.hideExteriorWallsInAr;
    const prevOpacity = this.calibrationState.opacity;
    const prevDepth = this.calibrationState.depthOcclusion;

    this.calibrationState = next;
    saveCalibration(this.calibrationState);

    if (this.activeMode === 'ar') {
      if (this.calibrationState.pose) {
        applyCalibrationPoseToGroup(this.planAnchorGroup, this.calibrationState.pose);
        this.planAnchorGroup.visible = true;
      }
      if (prevHideExt !== next.hideExteriorWallsInAr) {
        this.hideExteriorWalls = next.hideExteriorWallsInAr;
        this.callbacks.onHideExteriorWallsChange?.(next.hideExteriorWallsInAr);
      }
      if (Math.abs(prevOpacity - next.opacity) > 1e-4) {
        this.callbacks.onOpacityChange?.(next.opacity);
      }
      if (prevDepth !== next.depthOcclusion && this.depthOcclusionSupported) {
        this.depthOcclusionActive = next.depthOcclusion;
        this.syncDepthSensingMesh();
        this.callbacks.onDepthOcclusionChange?.(
          this.depthOcclusionActive,
          this.depthOcclusionSupported,
        );
      }
    }

    this.hudDirty = true;
    this.spatialMenu.setState(this.buildMenuState());
    this.callbacks.onCalibrationChange?.(this.getCalibrationState());
    return this.getCalibrationState();
  }

  public resetCalibrationAnchor(): void {
    this.pendingWorldHitA = null;
    this.pointAMarker.visible = false;
    this.calibrationBaseline.visible = false;

    if (this.isCustomImageMode) {
      this.customImagePose = null;
      this.customImageLocked = false;
      this.customPreviewScale = 1.0;
      if (this.activeMode === 'ar') {
        this.planAnchorGroup.visible = false;
        this.setFlash('Custom image anchor cleared — aim at floor & pull Trigger');
      }
      this.hudDirty = true;
      this.spatialMenu.setState(this.buildMenuState());
      return;
    }

    this.calibrationState = {
      ...this.calibrationState,
      pose: null,
      locked: false,
    };
    saveCalibration(this.calibrationState);

    if (this.activeMode === 'ar') {
      this.planAnchorGroup.visible = false;
      this.setFlash('Anchor cleared — aim at Landmark A & pull Trigger');
    }
    this.hudDirty = true;
    this.spatialMenu.setState(this.buildMenuState());
    this.callbacks.onCalibrationChange?.(this.getCalibrationState());
  }

  public setViewStyle(viewStyle: ViewStyleMode): void {
    this.viewStyle = viewStyle;
    this.hudDirty = true;
    this.spatialMenu.setState({ viewStyle });
  }

  public setOpacity(opacity: number): void {
    const clamped = Math.max(0.1, Math.min(1.0, opacity));
    this.calibrationState = { ...this.calibrationState, opacity: clamped };
    saveCalibration(this.calibrationState);
    this.hudDirty = true;
    this.spatialMenu.setState({ opacity: clamped });
  }

  public setHideExteriorWalls(hide: boolean): void {
    this.hideExteriorWalls = hide;
    if (this.activeMode === 'ar') {
      this.calibrationState = { ...this.calibrationState, hideExteriorWallsInAr: hide };
      saveCalibration(this.calibrationState);
      this.callbacks.onCalibrationChange?.(this.getCalibrationState());
    }
    this.hudDirty = true;
    this.spatialMenu.setState({ hideExteriorWalls: hide });
  }

  /**
   * Starts a Meta Quest 3 Mixed Reality (`immersive-ar`) passthrough session.
   * Requests `local-floor`, optional `hit-test`, `plane-detection`, `anchors`, `hand-tracking`,
   * and opt-in `depth-sensing` with automatic clean retry without `depth-sensing` if unsupported.
   */
  public async enterAr(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.session) {
      await this.exitXr();
    }
    if (typeof navigator === 'undefined' || !navigator.xr) {
      this.callbacks.onToast?.('WebXR not available — open in Meta Quest Browser.', 'warn');
      return false;
    }

    const wantDepth = this.calibrationState.depthOcclusion;
    const buildInit = (withDepth: boolean, requireLocalFloor: boolean): ExtendedXrSessionInit => {
      const optionalFeatures: string[] = [
        'hit-test',
        'plane-detection',
        'anchors',
        'hand-tracking',
        'bounded-floor',
      ];
      if (!requireLocalFloor) {
        optionalFeatures.unshift('local-floor');
      }
      const init: ExtendedXrSessionInit = {
        requiredFeatures: requireLocalFloor ? ['local-floor'] : [],
        optionalFeatures,
      };
      if (withDepth) {
        optionalFeatures.push('depth-sensing');
        init.depthSensing = {
          usagePreference: ['gpu-optimized'],
          dataFormatPreference: ['luminance-alpha'],
        };
      }
      return init;
    };

    let session: XRSession;
    try {
      session = await navigator.xr.requestSession('immersive-ar', buildInit(wantDepth, true));
    } catch (err) {
      if (wantDepth) {
        try {
          session = await navigator.xr.requestSession('immersive-ar', buildInit(false, true));
          this.callbacks.onToast?.('Depth sensing unavailable — AR running without occlusion.', 'info');
        } catch {
          try {
            session = await navigator.xr.requestSession('immersive-ar', buildInit(false, false));
          } catch (err2) {
            const msg = err2 instanceof Error ? err2.message : String(err2);
            this.callbacks.onToast?.(`Could not start AR session: ${msg}`, 'warn');
            return false;
          }
        }
      } else {
        try {
          session = await navigator.xr.requestSession('immersive-ar', buildInit(false, false));
        } catch {
          const msg = err instanceof Error ? err.message : String(err);
          this.callbacks.onToast?.(`Could not start AR session: ${msg}`, 'warn');
          return false;
        }
      }
    }

    const enabledFeatures = (session as SessionWithEnabledFeatures).enabledFeatures ?? [];
    this.depthOcclusionSupported =
      enabledFeatures.includes('depth-sensing') ||
      (typeof this.renderer.xr.hasDepthSensing === 'function' && this.renderer.xr.hasDepthSensing());
    this.depthOcclusionActive = this.depthOcclusionSupported && wantDepth;

    await this.attachSession(session, 'ar');

    // Optional viewer hit-test source for floor elevation refinement
    try {
      const viewerSpace = await session.requestReferenceSpace('viewer');
      if (typeof session.requestHitTestSource === 'function') {
        this.hitTestSource = (await session.requestHitTestSource({ space: viewerSpace })) ?? null;
      }
    } catch {
      this.hitTestSource = null;
    }

    // Default to hiding virtual exterior walls in AR so real windows/fireplace show cleanly
    this.hideExteriorWalls = this.calibrationState.hideExteriorWallsInAr;
    this.callbacks.onHideExteriorWallsChange?.(this.hideExteriorWalls);
    this.callbacks.onOpacityChange?.(this.calibrationState.opacity);
    this.callbacks.onDepthOcclusionChange?.(
      this.depthOcclusionActive,
      this.depthOcclusionSupported,
    );

    const activeArPose = this.isCustomImageMode
      ? this.customImagePose
      : this.calibrationState.pose;
    if (activeArPose) {
      applyCalibrationPoseToGroup(this.planAnchorGroup, activeArPose);
      this.planAnchorGroup.visible = true;
      this.setFlash(
        this.isCustomImageMode
          ? 'Custom 2D plan active · Press Y for Design Menu'
          : 'Saved floor anchor restored · Press Y for Design Menu',
      );
    } else {
      this.planAnchorGroup.visible = false;
      const lmA = LANDMARKS_BY_ID[this.calibrationState.landmarkA];
      this.setFlash(
        this.isCustomImageMode
          ? 'Point at real floor corner & pull Right Trigger to place'
          : `Step 1/2: Point at ${lmA?.shortLabel ?? 'Landmark A'} & pull Trigger`,
      );
    }

    this.hudDirty = true;
    this.spatialMenu.setState(this.buildMenuState());
    return true;
  }

  /**
   * Starts a Full 3D Immersion (`immersive-vr`) session where you can walk any floorplan
   * from anywhere at true 1:1 scale with collision-aware Left Stick walking, 30° snap-turn,
   * parabolic teleportation, and the Floating Spatial Design Menu.
   */
  public async enterVr(initialPose?: { xM: number; zM: number; yawRad: number }): Promise<boolean> {
    if (this.disposed) return false;
    if (this.session) {
      await this.exitXr();
    }
    if (typeof navigator === 'undefined' || !navigator.xr) {
      this.callbacks.onToast?.('WebXR not available — open in Meta Quest Browser or VR headset.', 'warn');
      return false;
    }

    let session: XRSession;
    try {
      session = await navigator.xr.requestSession('immersive-vr', {
        requiredFeatures: ['local-floor'],
        optionalFeatures: ['hand-tracking', 'bounded-floor'],
      });
    } catch {
      try {
        session = await navigator.xr.requestSession('immersive-vr', {
          optionalFeatures: ['local-floor', 'hand-tracking'],
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.callbacks.onToast?.(`Could not start VR session: ${msg}`, 'warn');
        return false;
      }
    }

    this.depthOcclusionSupported = false;
    this.depthOcclusionActive = false;

    await this.attachSession(session, 'vr');

    // In VR, keep canonical world coordinates (identity) while NEVER wiping saved AR pose!
    applyCalibrationPoseToGroup(this.planAnchorGroup, null);
    this.planAnchorGroup.visible = true;
    this.hideExteriorWalls = false;
    this.callbacks.onHideExteriorWallsChange?.(false);
    this.callbacks.onOpacityChange?.(1.0);

    // Position vrRig cleanly inside the basement
    let spawnX = initialPose?.xM ?? 4.1;
    let spawnZ = initialPose?.zM ?? 8.8;
    let spawnYaw = initialPose?.yawRad ?? 0.9;

    if (this.shell && this.activePlan && !this.isCustomImageMode) {
      if (!initialPose) {
        const presets =
          this.roomPresets.length > 0
            ? this.roomPresets
            : getRoomSpawnPresetsMeters(this.shell, this.activePlan);
        const start = presets.find((p) => p.id === 'fireplace') ?? presets[0];
        if (start) {
          spawnX = start.xM;
          spawnZ = start.zM;
          spawnYaw = start.yawRad;
        }
      }
      const safe = snapToSafeWalkableMeters(this.shell, this.activePlan, spawnX, spawnZ);
      spawnX = safe.xM;
      spawnZ = safe.zM;
      this.lastTelemetry = queryWalkTelemetryMeters(this.shell, this.activePlan, spawnX, spawnZ);
    }

    this.vrRig.position.set(spawnX, 0, spawnZ);
    this.vrRig.rotation.set(0, spawnYaw, 0);
    this.vrLowHeadFrames = 0;

    this.setFlash('L-Stick Walk · R-Stick 30° Turn · Trigger Teleport · Y Menu');
    this.hudDirty = true;
    this.spatialMenu.setState(this.buildMenuState());
    return true;
  }

  public async exitXr(): Promise<void> {
    if (!this.session) return;
    const s = this.session;
    try {
      await s.end();
    } catch {
      this.cleanupSession();
    }
  }

  private async attachSession(session: XRSession, mode: 'ar' | 'vr'): Promise<void> {
    // Save pre-XR desktop renderer/camera state
    this.savedCamParent = this.camera.parent;
    this.savedCamPos.copy(this.camera.position);
    this.savedCamQuat.copy(this.camera.quaternion);
    this.savedCamFov = this.camera.fov;
    this.renderer.getClearColor(this.savedClearColor);
    this.savedClearAlpha = this.renderer.getClearAlpha();
    this.savedSceneBg = this.scene.background;

    this.session = session;
    this.activeMode = mode;
    this.pendingWorldHitA = null;
    this.reticleHitPos = null;
    this.vrTeleportTarget = null;
    this.vrTeleportTriggerHeld = false;
    this.detectedFloorY = 0;
    this.prevBtn = { a: false, b: false, x: false, y: false };
    this.snapTurnReady = true;

    this.renderer.xr.setReferenceSpaceType('local-floor');
    await this.renderer.xr.setSession(session);
    session.addEventListener('end', this.onSessionEndBound);

    if (mode === 'ar') {
      this.renderer.setClearAlpha(0);
    } else {
      this.renderer.setClearAlpha(1);
    }

    // Mount camera & controllers inside vrRig so both VR movement and AR identity share clean ownership
    this.vrRig.position.set(0, 0, 0);
    this.vrRig.rotation.set(0, 0, 0);
    if (this.vrRig.parent !== this.scene) {
      this.scene.add(this.vrRig);
    }
    this.vrRig.add(this.camera);
    this.camera.position.set(0, 0, 0);
    this.camera.quaternion.identity();
    for (let i = 0; i < 2; i += 1) {
      this.vrRig.add(this.controllers[i]);
      this.vrRig.add(this.grips[i]);
      this.gripVisuals[i].visible = mode === 'vr';
    }

    this.xrRoot.visible = true;
    this.spatialMenu.hide();
    this.statusHudMesh.visible = true;
    this.pointAMarker.visible = false;
    this.calibrationBaseline.visible = false;
    this.arReticle.visible = false;
    this.vrArcLine.visible = false;
    this.vrLandingRing.visible = false;

    this.syncDepthSensingMesh();
    this.callbacks.onSessionModeChange?.(mode, this.getCapabilityStatus());
  }

  private cleanupSession(): void {
    const wasMode = this.activeMode;
    if (this.session) {
      this.session.removeEventListener('end', this.onSessionEndBound);
    }
    if (this.hitTestSource) {
      try {
        this.hitTestSource.cancel();
      } catch {
        // Ignore already-ended session
      }
      this.hitTestSource = null;
    }

    this.session = null;
    this.activeMode = 'none';
    this.pendingWorldHitA = null;
    this.reticleHitPos = null;
    this.vrTeleportTarget = null;
    this.vrTeleportTriggerHeld = false;

    // Detach rig & restore desktop camera seamlessly
    for (let i = 0; i < 2; i += 1) {
      this.vrRig.remove(this.controllers[i]);
      this.vrRig.remove(this.grips[i]);
      this.gripVisuals[i].visible = false;
      this.controllerHandedness[i] = null;
    }
    if (this.savedCamParent) {
      this.savedCamParent.add(this.camera);
    } else {
      this.scene.add(this.camera);
    }
    this.scene.remove(this.vrRig);

    this.camera.position.copy(this.savedCamPos);
    this.camera.quaternion.copy(this.savedCamQuat);
    this.camera.fov = this.savedCamFov;
    this.camera.updateProjectionMatrix();

    // Restore WebGL background/clear state
    this.renderer.setClearColor(this.savedClearColor, this.savedClearAlpha);
    this.scene.background = this.savedSceneBg;

    // Restore planAnchorGroup to canonical desktop identity without erasing saved AR calibration!
    applyCalibrationPoseToGroup(this.planAnchorGroup, null);
    this.planAnchorGroup.visible = true;

    this.spatialMenu.hide();
    this.xrRoot.visible = false;
    this.rightLaser.visible = false;
    this.leftLaser.visible = false;
    this.menuHitDot.visible = false;
    this.arReticle.visible = false;
    this.pointAMarker.visible = false;
    this.calibrationBaseline.visible = false;
    this.vrArcLine.visible = false;
    this.vrLandingRing.visible = false;
    this.statusHudMesh.visible = false;

    if (this.calibrationDirtyForSave) {
      saveCalibration(this.calibrationState);
      this.calibrationDirtyForSave = false;
    }

    if (wasMode !== 'none') {
      this.callbacks.onSessionModeChange?.('none', this.getCapabilityStatus());
    }
  }

  /**
   * Teleports the VR rig cleanly so the user's headset lands at (xM, zM) facing yawRad (optional).
   */
  public teleportVrToMeters(xM: number, zM: number, yawRad?: number): void {
    let targetX = xM;
    let targetZ = zM;
    if (this.shell && this.activePlan && !this.isCustomImageMode) {
      const safe = snapToSafeWalkableMeters(this.shell, this.activePlan, xM, zM);
      targetX = safe.xM;
      targetZ = safe.zM;
    }

    const localHeadX = this.camera.position.x;
    const localHeadZ = this.camera.position.z;

    if (typeof yawRad === 'number' && Number.isFinite(yawRad)) {
      this.tmpDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const localHeadYaw = Math.atan2(-this.tmpDir.x, -this.tmpDir.z);
      this.vrRig.rotation.y = normalizeAngleRad(yawRad - localHeadYaw);
    }

    const cos = Math.cos(this.vrRig.rotation.y);
    const sin = Math.sin(this.vrRig.rotation.y);
    const offsetX = localHeadX * cos + localHeadZ * sin;
    const offsetZ = -localHeadX * sin + localHeadZ * cos;

    this.vrRig.position.x = targetX - offsetX;
    this.vrRig.position.z = targetZ - offsetZ;
    this.vrRig.updateMatrixWorld(true);

    if (this.shell && this.activePlan) {
      this.lastTelemetry = queryWalkTelemetryMeters(this.shell, this.activePlan, targetX, targetZ);
      this.hudDirty = true;
      this.spatialMenu.setState({ telemetry: this.lastTelemetry });
    }
  }

  public teleportVrToPreset(preset: RoomTeleportPreset): void {
    this.teleportVrToMeters(preset.xM, preset.zM, preset.yawRad);
    this.setFlash(`Teleported → ${preset.label}`);
  }

  /**
   * Returns current XR headset pose in canonical basement meters (useful for ceiling
   * visibility updates and 2D minimap tracking during VR/AR sessions).
   */
  public getHeadPoseMeters(): { xM: number; yM: number; zM: number; yawRad: number } | null {
    if (this.activeMode === 'none') return null;
    this.tmpDir.set(0, 0, -1).applyQuaternion(this.tmpHeadQuat);
    const worldYaw = Math.atan2(-this.tmpDir.x, -this.tmpDir.z);

    if (this.activeMode === 'ar' && !this.isCustomImageMode && this.calibrationState.pose) {
      const [xM, yM, zM] = inverseTransformWorldPointByPose(
        this.tmpHeadPos,
        this.calibrationState.pose,
      );
      return {
        xM,
        yM,
        zM,
        yawRad: normalizeAngleRad(worldYaw - this.calibrationState.pose.rotationY),
      };
    }

    return {
      xM: this.tmpHeadPos.x,
      yM: this.tmpHeadPos.y,
      zM: this.tmpHeadPos.z,
      yawRad: worldYaw,
    };
  }

  /**
   * Per-frame XR update called from main.ts's `renderer.setAnimationLoop((time, frame) => ...)`.
   */
  public update(dtRaw: number, xrFrame?: XRFrame): void {
    if (this.disposed || this.activeMode === 'none') return;
    const dt = Math.min(Math.max(dtRaw, 0), 0.05);

    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) {
        this.flashText = '';
        this.hudDirty = true;
        this.spatialMenu.setState({ flashMessage: '' });
      }
    }

    // Throttled calibration persistence during smooth thumbstick micro-adjustments
    if (this.calibrationDirtyForSave) {
      this.calibrationSaveTimer += dt;
      if (this.calibrationSaveTimer >= 0.45) {
        this.calibrationSaveTimer = 0;
        this.calibrationDirtyForSave = false;
        saveCalibration(this.calibrationState);
        this.callbacks.onCalibrationChange?.(this.getCalibrationState());
      }
    }

    this.updateHeadPose();
    this.spatialMenu.update(dt);

    // 1. Check Spatial Menu ray intersection (right controller prioritized, then left)
    const menuHit = this.updateMenuRaycastAndLasers();

    // 2. Mode-specific spatial interaction
    if (this.activeMode === 'ar') {
      this.updateArFloorElevation(xrFrame);
      this.updateArReticleAndPreview(Boolean(menuHit));
      this.updateArControls(dt);
      this.syncDepthSensingMesh();
    } else if (this.activeMode === 'vr') {
      this.updateVrEyeHeightFallback();
      this.updateVrLocomotion(dt);
      this.updateVrTeleportArc(Boolean(menuHit));
      this.updateVrTelemetry(dt);
    }

    // 3. Shared Quest controller face buttons (A, B, X, Y)
    this.updateFaceButtons();

    // 4. Compact status pill HUD when Spatial Menu is hidden
    this.updateStatusHud();
  }

  private updateHeadPose(): void {
    const xrCam = this.renderer.xr.getCamera();
    xrCam.getWorldPosition(this.tmpHeadPos);
    xrCam.getWorldQuaternion(this.tmpHeadQuat);
  }

  private updateMenuRaycastAndLasers(): boolean {
    const rightCtrl = this.getControllerByHand('right');
    const leftCtrl = this.getControllerByHand('left');

    this.rightLaser.visible = false;
    this.leftLaser.visible = false;
    this.menuHitDot.visible = false;

    if (!this.spatialMenu.isVisible()) {
      this.spatialMenu.setHoveredId(null);
      return false;
    }

    let anyHit = false;
    const tryRay = (ctrl: THREE.XRTargetRaySpace | null, laser: THREE.Line): boolean => {
      if (!ctrl) return false;
      ctrl.getWorldPosition(this.tmpPos);
      ctrl.getWorldQuaternion(this.tmpQuat);
      this.tmpDir.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();
      this.raycaster.set(this.tmpPos, this.tmpDir);
      this.raycaster.far = 4.5;

      const hit = this.spatialMenu.intersectRay(this.raycaster);
      if (hit) {
        laser.position.copy(this.tmpPos);
        laser.quaternion.copy(this.tmpQuat);
        laser.scale.set(1, 1, Math.max(0.05, hit.distance / 4.5));
        (laser.material as THREE.LineBasicMaterial).color.setHex(
          hit.buttonId ? 0xe5a93c : 0x4cc9f0,
        );
        laser.visible = true;

        this.menuHitDot.position.copy(hit.point);
        this.menuHitDot.visible = true;
        return true;
      }
      return false;
    };

    if (tryRay(rightCtrl, this.rightLaser)) {
      anyHit = true;
    } else if (tryRay(leftCtrl, this.leftLaser)) {
      anyHit = true;
    } else if (rightCtrl) {
      // Show subtle short aiming laser while menu is open
      rightCtrl.getWorldPosition(this.tmpPos);
      rightCtrl.getWorldQuaternion(this.tmpQuat);
      this.rightLaser.position.copy(this.tmpPos);
      this.rightLaser.quaternion.copy(this.tmpQuat);
      this.rightLaser.scale.set(1, 1, 0.35);
      (this.rightLaser.material as THREE.LineBasicMaterial).color.setHex(0x4cc9f0);
      this.rightLaser.visible = true;
    }

    return anyHit;
  }

  private updateArFloorElevation(xrFrame?: XRFrame): void {
    if (!xrFrame || !this.hitTestSource) return;
    const refSpace = this.renderer.xr.getReferenceSpace();
    if (!refSpace) return;
    try {
      const results = xrFrame.getHitTestResults(this.hitTestSource);
      if (results.length > 0) {
        const pose = results[0].getPose(refSpace);
        if (pose) {
          const hitY = pose.transform.position.y;
          // Only adopt plausible floor elevations within ±25cm of local-floor origin
          if (Math.abs(hitY) < 0.25) {
            this.detectedFloorY = this.detectedFloorY * 0.88 + hitY * 0.12;
          }
        }
      }
    } catch {
      // Hit-test results may be momentarily unavailable
    }
  }

  private updateArReticleAndPreview(menuBlocking: boolean): void {
    const rightCtrl = this.getControllerByHand('right');
    const isLocked = this.isCustomImageMode
      ? this.customImageLocked
      : this.calibrationState.locked;
    if (menuBlocking || isLocked || !rightCtrl) {
      this.arReticle.visible = false;
      this.calibrationBaseline.visible = false;
      this.reticleHitPos = null;
      return;
    }

    rightCtrl.getWorldPosition(this.tmpPos);
    rightCtrl.getWorldQuaternion(this.tmpQuat);
    this.tmpDir.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();

    // Intersect controller ray against real floor plane y = detectedFloorY
    if (this.tmpDir.y >= -0.02) {
      this.arReticle.visible = false;
      this.calibrationBaseline.visible = false;
      this.reticleHitPos = null;
      return;
    }

    const t = (this.detectedFloorY - this.tmpPos.y) / this.tmpDir.y;
    if (t <= 0.1 || t > 18) {
      this.arReticle.visible = false;
      this.calibrationBaseline.visible = false;
      this.reticleHitPos = null;
      return;
    }

    this.tmpHitVec.copy(this.tmpPos).addScaledVector(this.tmpDir, t);
    this.tmpHitVec.y = this.detectedFloorY;
    this.reticleHitPos = this.tmpHitVec.clone();

    this.arReticle.position.set(this.tmpHitVec.x, this.detectedFloorY + 0.005, this.tmpHitVec.z);
    this.arReticle.visible = true;

    // Color-code reticle: Amber for Point A / 1-Pt, Cyan for Point B
    const awaitingPointB =
      !this.isCustomImageMode &&
      this.calibrationState.mode === 'two-point' &&
      this.pendingWorldHitA !== null;
    this.arReticleOuterMat.color.setHex(awaitingPointB ? 0x4cc9f0 : 0xe5a93c);

    // Show right laser down to the floor reticle
    this.rightLaser.position.copy(this.tmpPos);
    this.rightLaser.quaternion.copy(this.tmpQuat);
    this.rightLaser.scale.set(1, 1, Math.min(1, t / 4.5));
    (this.rightLaser.material as THREE.LineBasicMaterial).color.setHex(
      awaitingPointB ? 0x4cc9f0 : 0xe5a93c,
    );
    this.rightLaser.visible = true;

    // Live 2-Point alignment preview while aiming toward Landmark B!
    if (awaitingPointB && this.pendingWorldHitA) {
      const basePos = this.calibrationBaseline.geometry.getAttribute(
        'position',
      ) as THREE.BufferAttribute;
      basePos.setXYZ(0, this.pendingWorldHitA.x, this.detectedFloorY + 0.015, this.pendingWorldHitA.z);
      basePos.setXYZ(1, this.tmpHitVec.x, this.detectedFloorY + 0.015, this.tmpHitVec.z);
      basePos.needsUpdate = true;
      this.calibrationBaseline.visible = true;

      if (this.pendingWorldHitA.distanceTo(this.tmpHitVec) > 0.25) {
        const lmA = getLandmarkMeters(this.calibrationState.landmarkA);
        const lmB = getLandmarkMeters(this.calibrationState.landmarkB);
        const previewPose = solveTwoPointCalibration(
          lmA,
          lmB,
          [this.pendingWorldHitA.x, this.detectedFloorY + AR_FLOOR_LIFT_M, this.pendingWorldHitA.z],
          [this.tmpHitVec.x, this.detectedFloorY + AR_FLOOR_LIFT_M, this.tmpHitVec.z],
          1.0,
        );
        applyCalibrationPoseToGroup(this.planAnchorGroup, previewPose);
        this.planAnchorGroup.visible = true;
      }
    } else {
      this.calibrationBaseline.visible = false;
    }
  }

  private updateArControls(dt: number): void {
    const rightGp = this.getGamepadByHand('right');
    const leftGp = this.getGamepadByHand('left');

    // Left Stick Y -> Live AR Opacity (works even when anchor is locked!)
    const [, rawLy] = readStickAxes(leftGp);
    const ly = applyDeadzone(rawLy);
    if (ly !== 0) {
      const nextOpacity = Math.max(
        0.12,
        Math.min(1.0, this.calibrationState.opacity - ly * dt * 0.72),
      );
      if (Math.abs(nextOpacity - this.calibrationState.opacity) > 0.002) {
        this.calibrationState = { ...this.calibrationState, opacity: nextOpacity };
        this.callbacks.onOpacityChange?.(nextOpacity);
        this.calibrationDirtyForSave = true;
        this.hudDirty = true;
        this.spatialMenu.setState({ opacity: nextOpacity });
      }
    }

    // Right Stick (when unlocked and calibrated): micro-rotate + fine nudge (or scale in Custom Image mode)
    const isLocked = this.isCustomImageMode
      ? this.customImageLocked
      : this.calibrationState.locked;
    const activePose = this.isCustomImageMode
      ? this.customImagePose
      : this.calibrationState.pose;

    if (!isLocked && activePose && !this.pendingWorldHitA) {
      const [rawRx, rawRy] = readStickAxes(rightGp);
      const rx = applyDeadzone(rawRx);
      const ry = applyDeadzone(rawRy);
      if (rx !== 0 || ry !== 0) {
        let nextPose: CalibrationPose = activePose;
        const pivot = this.isCustomImageMode
          ? { xM: 0, zM: 0 }
          : getLandmarkMeters(this.calibrationState.landmarkA);

        if (rx !== 0) {
          nextPose = rotateCalibrationPoseAroundLandmark(nextPose, pivot, -rx * dt * 1.15);
        }

        if (ry !== 0) {
          if (this.isCustomImageMode) {
            const newScale = nextPose.scale * Math.exp(-ry * dt * 0.85);
            nextPose = scaleCalibrationPoseAroundLandmark(nextPose, pivot, newScale);
            this.customPreviewScale = nextPose.scale;
          } else {
            // Built-in architectural plans stay locked to exact 1.000 scale; Right Stick Y micro-nudges along head forward
            this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpHeadQuat);
            this.tmpFwd.y = 0;
            if (this.tmpFwd.lengthSq() < 1e-4) {
              this.tmpFwd.set(0, 0, -1);
            } else {
              this.tmpFwd.normalize();
            }
            const nudgeDist = -ry * dt * 0.35;
            nextPose = nudgeCalibrationPose(
              nextPose,
              this.tmpFwd.x * nudgeDist,
              0,
              this.tmpFwd.z * nudgeDist,
            );
          }
        }

        if (this.isCustomImageMode) {
          this.customImagePose = nextPose;
        } else {
          this.calibrationState = { ...this.calibrationState, pose: nextPose };
          this.calibrationDirtyForSave = true;
        }
        applyCalibrationPoseToGroup(this.planAnchorGroup, nextPose);
        this.hudDirty = true;
      }
    }
  }

  private updateVrEyeHeightFallback(): void {
    // Real Quest local-floor gives camera.position.y ~1.4-1.8m.
    // Some desktop WebXR emulators report y = 0; lift rig smoothly to exact 5'8" (WALKER_EYE_M).
    if (this.camera.position.y < 0.25) {
      this.vrLowHeadFrames += 1;
      if (this.vrLowHeadFrames > 10 && this.vrRig.position.y < 0.1) {
        this.vrRig.position.y = WALKER_EYE_M;
      }
    } else {
      this.vrLowHeadFrames = 0;
      if (this.vrRig.position.y > 0.1) {
        this.vrRig.position.y = 0;
      }
    }
  }

  private updateVrLocomotion(dt: number): void {
    const leftGp = this.getGamepadByHand('left');
    const rightGp = this.getGamepadByHand('right');

    // 1. Left Stick: Collision-aware smooth walking relative to head yaw
    const [rawLx, rawLy] = readStickAxes(leftGp);
    const lx = applyDeadzone(rawLx);
    const ly = applyDeadzone(rawLy);
    const moveFwd = -ly;
    const moveRight = lx;

    if (Math.hypot(moveFwd, moveRight) > 1e-3) {
      this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpHeadQuat);
      this.tmpFwd.y = 0;
      if (this.tmpFwd.lengthSq() < 1e-4) {
        this.tmpFwd.set(0, 0, -1);
      } else {
        this.tmpFwd.normalize();
      }
      this.tmpRight.set(-this.tmpFwd.z, 0, this.tmpFwd.x); // fwd × up (0,1,0)

      const mag = Math.min(1, Math.hypot(moveFwd, moveRight));
      const normScale = mag / Math.hypot(moveFwd, moveRight);
      const dx = (this.tmpFwd.x * moveFwd + this.tmpRight.x * moveRight) * normScale * VR_WALK_SPEED_MPS * dt;
      const dz = (this.tmpFwd.z * moveFwd + this.tmpRight.z * moveRight) * normScale * VR_WALK_SPEED_MPS * dt;

      if (this.shell && this.activePlan && !this.isCustomImageMode) {
        const resolved = resolveWalkStepMeters(
          this.shell,
          this.activePlan,
          this.tmpHeadPos.x,
          this.tmpHeadPos.z,
          this.tmpHeadPos.x + dx,
          this.tmpHeadPos.z + dz,
          false,
        );
        this.vrRig.position.x += resolved.xM - this.tmpHeadPos.x;
        this.vrRig.position.z += resolved.zM - this.tmpHeadPos.z;
      } else {
        this.vrRig.position.x += dx;
        this.vrRig.position.z += dz;
      }
    }

    // 2. Right Stick X: 30° comfort snap-turn pivoting around user's real head XZ
    const [rawRx] = readStickAxes(rightGp);
    if (this.snapTurnReady && Math.abs(rawRx) > SNAP_TRIGGER_THRESH) {
      const deltaYaw = rawRx > 0 ? -SNAP_TURN_RAD : SNAP_TURN_RAD;
      const hx = this.tmpHeadPos.x;
      const hz = this.tmpHeadPos.z;
      const rxOff = this.vrRig.position.x - hx;
      const rzOff = this.vrRig.position.z - hz;
      const cos = Math.cos(deltaYaw);
      const sin = Math.sin(deltaYaw);

      this.vrRig.position.x = hx + (rxOff * cos + rzOff * sin);
      this.vrRig.position.z = hz + (-rxOff * sin + rzOff * cos);
      this.vrRig.rotation.y = normalizeAngleRad(this.vrRig.rotation.y + deltaYaw);
      this.snapTurnReady = false;
    } else if (!this.snapTurnReady && Math.abs(rawRx) < SNAP_RELEASE_THRESH) {
      this.snapTurnReady = true;
    }
  }

  private updateVrTeleportArc(menuBlocking: boolean): void {
    const rightCtrl = this.getControllerByHand('right');
    if (menuBlocking || !rightCtrl) {
      this.vrArcLine.visible = false;
      this.vrLandingRing.visible = false;
      this.vrTeleportTarget = null;
      return;
    }

    rightCtrl.getWorldPosition(this.tmpPos);
    rightCtrl.getWorldQuaternion(this.tmpQuat);
    this.tmpDir.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();

    // Only cast teleport arc when pointing roughly forward/downward (not straight up at ceiling)
    if (this.tmpDir.y > 0.58) {
      this.vrArcLine.visible = false;
      this.vrLandingRing.visible = false;
      this.vrTeleportTarget = null;
      return;
    }

    const vx = this.tmpDir.x * VR_TELEPORT_SPEED;
    const vy = this.tmpDir.y * VR_TELEPORT_SPEED;
    const vz = this.tmpDir.z * VR_TELEPORT_SPEED;
    const y0 = Math.max(0.05, this.tmpPos.y);

    // Solve y0 + vy * t + 0.5 * g * t^2 = 0 for positive flight time tHit
    const a = 0.5 * VR_TELEPORT_GRAVITY;
    const disc = vy * vy - 4 * a * y0;
    if (disc < 0) {
      this.vrArcLine.visible = false;
      this.vrLandingRing.visible = false;
      this.vrTeleportTarget = null;
      return;
    }

    const tHit = (-vy - Math.sqrt(disc)) / (2 * a);
    if (!Number.isFinite(tHit) || tHit <= 0.04 || tHit > 2.5) {
      this.vrArcLine.visible = false;
      this.vrLandingRing.visible = false;
      this.vrTeleportTarget = null;
      return;
    }

    const rawEndX = this.tmpPos.x + vx * tHit;
    const rawEndZ = this.tmpPos.z + vz * tHit;
    if (Math.hypot(rawEndX - this.tmpHeadPos.x, rawEndZ - this.tmpHeadPos.z) > VR_TELEPORT_MAX_DIST_M) {
      this.vrArcLine.visible = false;
      this.vrLandingRing.visible = false;
      this.vrTeleportTarget = null;
      return;
    }

    let landX = rawEndX;
    let landZ = rawEndZ;
    if (this.shell && this.activePlan && !this.isCustomImageMode) {
      const safe = snapToSafeWalkableMeters(this.shell, this.activePlan, rawEndX, rawEndZ);
      landX = safe.xM;
      landZ = safe.zM;
    }

    // Populate smooth parabolic arc vertices bending gently toward the snapped safe landing spot
    const posAttr = this.vrArcLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i <= VR_ARC_SEGMENTS; i += 1) {
      const u = i / VR_ARC_SEGMENTS;
      const t = u * tHit;
      const px = this.tmpPos.x + vx * t + (landX - rawEndX) * u * u;
      const py = Math.max(0.015, y0 + vy * t + a * t * t);
      const pz = this.tmpPos.z + vz * t + (landZ - rawEndZ) * u * u;
      posAttr.setXYZ(i, px, py, pz);
    }
    posAttr.needsUpdate = true;

    this.vrArcMat.color.setHex(this.vrTeleportTriggerHeld ? 0x3dd68c : 0x4cc9f0);
    this.vrArcMat.opacity = this.vrTeleportTriggerHeld ? 0.96 : 0.65;
    this.vrArcLine.visible = true;

    this.vrLandingRing.position.set(landX, 0.014, landZ);
    this.vrLandingRing.visible = true;
    this.vrTeleportTarget = new THREE.Vector3(landX, 0, landZ);
  }

  private updateVrTelemetry(dt: number): void {
    if (!this.shell || !this.activePlan) return;
    this.telemetryTimer += dt;
    if (this.telemetryTimer < 0.25) return;
    this.telemetryTimer = 0;

    const tel = queryWalkTelemetryMeters(
      this.shell,
      this.activePlan,
      this.tmpHeadPos.x,
      this.tmpHeadPos.z,
    );
    if (
      !this.lastTelemetry ||
      this.lastTelemetry.roomName !== tel.roomName ||
      this.lastTelemetry.ceilingLabel !== tel.ceilingLabel
    ) {
      this.lastTelemetry = tel;
      this.hudDirty = true;
      this.spatialMenu.setState({ telemetry: tel });
    }
  }

  private updateFaceButtons(): void {
    const rightGp = this.getGamepadByHand('right');
    const leftGp = this.getGamepadByHand('left');

    const a = Boolean(rightGp?.buttons[4]?.pressed);
    const b = Boolean(rightGp?.buttons[5]?.pressed);
    const x = Boolean(leftGp?.buttons[4]?.pressed);
    const y = Boolean(leftGp?.buttons[5]?.pressed);

    // A button (Right primary): Lock/Unlock anchor in AR, or cycle room presets in VR
    if (a && !this.prevBtn.a) {
      if (this.activeMode === 'ar') {
        this.toggleAnchorLock();
      } else if (this.activeMode === 'vr' && this.roomPresets.length > 0) {
        this.vrPresetCycleIdx = (this.vrPresetCycleIdx + 1) % this.roomPresets.length;
        const target = this.roomPresets[this.vrPresetCycleIdx];
        if (target) this.teleportVrToPreset(target);
      }
    }

    // B button (Right secondary): Cycle View Style (Full 3D -> Cutaway -> Blueprint -> X-Ray)
    if (b && !this.prevBtn.b) {
      const idx = VIEW_CYCLE_ORDER.indexOf(this.viewStyle);
      const next = VIEW_CYCLE_ORDER[(idx + 1) % VIEW_CYCLE_ORDER.length];
      this.viewStyle = next;
      this.callbacks.onViewStyleChange?.(next);
      this.setFlash(`View → ${this.formatViewStyleLabel(next)}`);
      this.spatialMenu.setState({ viewStyle: next });
    }

    // X button (Left primary): Instant A<->B Flip (or Next Featured plan)
    if (x && !this.prevBtn.x) {
      if (this.previousPlanId) {
        this.callbacks.onFlipAB?.();
        this.setFlash('Flipped A↔B Plan');
      } else {
        this.callbacks.onNextPlan?.();
        this.setFlash('Next Floorplan');
      }
    }

    // Y button (Left secondary): Toggle Floating 3D Spatial Design Menu
    if (y && !this.prevBtn.y) {
      const opened = this.spatialMenu.toggle(this.tmpHeadPos, this.tmpHeadQuat);
      this.statusHudMesh.visible = !opened;
      if (opened) {
        this.spatialMenu.setState(this.buildMenuState());
      }
    }

    this.prevBtn = { a, b, x, y };
  }

  private handleControllerSelect(index: number): void {
    if (this.activeMode === 'none') return;
    const ctrl = this.controllers[index];
    const hand = this.getHandedness(index);

    // 1. Always check Spatial Menu first (works for both controllers & hand-tracking pinch!)
    if (this.spatialMenu.isVisible()) {
      ctrl.getWorldPosition(this.tmpPos);
      ctrl.getWorldQuaternion(this.tmpQuat);
      this.tmpDir.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();
      this.raycaster.set(this.tmpPos, this.tmpDir);
      this.raycaster.far = 4.5;

      const hit = this.spatialMenu.intersectRay(this.raycaster);
      if (hit) {
        if (hit.action) {
          this.executeSpatialMenuAction(hit.action);
        }
        return;
      }
    }

    // Only right controller/hand (or untagged primary controller) performs floor placement/teleport
    if (hand === 'left') return;

    if (this.activeMode === 'ar') {
      this.handleArFloorTrigger();
    } else if (this.activeMode === 'vr') {
      if (this.vrTeleportTarget) {
        this.teleportVrToMeters(this.vrTeleportTarget.x, this.vrTeleportTarget.z);
        this.setFlash('Teleported');
      }
    }
  }

  private handleArFloorTrigger(): void {
    const isLocked = this.isCustomImageMode
      ? this.customImageLocked
      : this.calibrationState.locked;
    if (isLocked) {
      this.setFlash('Anchor locked — press A to unlock');
      return;
    }
    if (!this.reticleHitPos) {
      this.setFlash('Point laser down at real basement floor');
      return;
    }

    const hit: [number, number, number] = [
      this.reticleHitPos.x,
      this.detectedFloorY + AR_FLOOR_LIFT_M,
      this.reticleHitPos.z,
    ];

    // Custom 2D image mode uses its own local pose + optional stick scale (never overwrites saved 2-pt basement pose!)
    if (this.isCustomImageMode) {
      const currentYaw = this.customImagePose?.rotationY ?? 0;
      const scale = this.customImagePose?.scale ?? this.customPreviewScale;
      const pose = solveOnePointCalibration({ xM: 0, zM: 0 }, hit, currentYaw, scale);
      this.pendingWorldHitA = null;
      this.pointAMarker.visible = false;
      this.calibrationBaseline.visible = false;

      this.customImagePose = pose;
      applyCalibrationPoseToGroup(this.planAnchorGroup, pose);
      this.planAnchorGroup.visible = true;
      this.setFlash('Placed 2D Plan! R-Stick rotate/scale · A to lock');
      this.spatialMenu.setState(this.buildMenuState());
      return;
    }

    if (this.calibrationState.mode === 'one-point') {
      const lmA = getLandmarkMeters(this.calibrationState.landmarkA);
      const currentYaw = this.calibrationState.pose?.rotationY ?? 0;
      const pose = solveOnePointCalibration(lmA, hit, currentYaw, 1.0);
      this.pendingWorldHitA = null;
      this.pointAMarker.visible = false;
      this.calibrationBaseline.visible = false;

      this.calibrationState = { ...this.calibrationState, pose };
      applyCalibrationPoseToGroup(this.planAnchorGroup, pose);
      this.planAnchorGroup.visible = true;
      saveCalibration(this.calibrationState);
      this.callbacks.onCalibrationChange?.(this.getCalibrationState());

      this.setFlash('Placed 1-Pt! R-Stick rotates · A to lock');
      this.spatialMenu.setState(this.buildMenuState());
      return;
    }

    // 2-Point Physical Landmark Calibration (true 1.000 millimeter scale!)
    const lmAObj = LANDMARKS_BY_ID[this.calibrationState.landmarkA];
    const lmBObj = LANDMARKS_BY_ID[this.calibrationState.landmarkB];

    if (!this.pendingWorldHitA) {
      // Step 1: Pin Point A on the real floor
      this.pendingWorldHitA = new THREE.Vector3(hit[0], hit[1], hit[2]);
      this.pointAMarker.position.set(hit[0], this.detectedFloorY + 0.005, hit[2]);
      this.pointAMarker.visible = true;

      // Immediately show live plan anchored at Point A so user sees orientation immediately
      const previewA = solveOnePointCalibration(
        lmAObj,
        hit,
        this.calibrationState.pose?.rotationY ?? 0,
        1.0,
      );
      applyCalibrationPoseToGroup(this.planAnchorGroup, previewA);
      this.planAnchorGroup.visible = true;

      this.setFlash(`Point A locked! Now aim at ${lmBObj?.shortLabel ?? 'Landmark B'} & pull Trigger`);
      this.hudDirty = true;
      this.spatialMenu.setState(this.buildMenuState());
      return;
    }

    // Step 2: Pin Point B & solve exact rigid transform (scale strictly 1.000!)
    const distAB = Math.hypot(
      hit[0] - this.pendingWorldHitA.x,
      hit[2] - this.pendingWorldHitA.z,
    );
    if (distAB < 0.35) {
      this.setFlash('Point B too close to Point A — aim farther apart');
      return;
    }

    const pose = solveTwoPointCalibration(
      lmAObj,
      lmBObj,
      [this.pendingWorldHitA.x, this.pendingWorldHitA.y, this.pendingWorldHitA.z],
      hit,
      1.0,
    );

    this.pendingWorldHitA = null;
    this.pointAMarker.visible = false;
    this.calibrationBaseline.visible = false;

    this.calibrationState = {
      ...this.calibrationState,
      pose,
      locked: true,
    };
    applyCalibrationPoseToGroup(this.planAnchorGroup, pose);
    this.planAnchorGroup.visible = true;
    saveCalibration(this.calibrationState);
    this.callbacks.onCalibrationChange?.(this.getCalibrationState());

    const errCm = (pose.errorMeters * 100).toFixed(1);
    this.setFlash(`2-Pt Locked! Residual ${errCm} cm · Press Y to switch designs`);
    this.hudDirty = true;
    this.spatialMenu.setState(this.buildMenuState());
  }

  private toggleAnchorLock(): void {
    if (this.isCustomImageMode) {
      if (!this.customImagePose) {
        this.setFlash('Place custom 2D plan first before locking');
        return;
      }
      this.customImageLocked = !this.customImageLocked;
      this.setFlash(
        this.customImageLocked
          ? 'Custom 2D plan LOCKED on floor'
          : 'Custom 2D plan unlocked — R-Stick rotate/scale',
      );
      this.spatialMenu.setState(this.buildMenuState());
      return;
    }

    if (!this.calibrationState.pose) {
      this.setFlash('Place anchor first before locking');
      return;
    }
    const nextLocked = !this.calibrationState.locked;
    this.pendingWorldHitA = null;
    this.pointAMarker.visible = false;
    this.calibrationBaseline.visible = false;

    this.calibrationState = { ...this.calibrationState, locked: nextLocked };
    saveCalibration(this.calibrationState);
    this.callbacks.onCalibrationChange?.(this.getCalibrationState());
    this.setFlash(nextLocked ? 'Anchor LOCKED on floor' : 'Anchor unlocked — fine-tune or re-place');
    this.spatialMenu.setState(this.buildMenuState());
  }

  private executeSpatialMenuAction(action: SpatialMenuAction): void {
    switch (action.type) {
      case 'select-plan':
        this.callbacks.onSelectPlan?.(action.planId);
        this.setFlash(`Switched plan`);
        break;
      case 'prev-plan':
        this.callbacks.onPrevPlan?.();
        break;
      case 'next-plan':
        this.callbacks.onNextPlan?.();
        break;
      case 'flip-ab':
        this.callbacks.onFlipAB?.();
        break;
      case 'set-view-style':
        this.viewStyle = action.viewStyle;
        this.callbacks.onViewStyleChange?.(action.viewStyle);
        this.spatialMenu.setState({ viewStyle: action.viewStyle });
        break;
      case 'toggle-hide-exterior': {
        const nextHide = !this.hideExteriorWalls;
        this.setHideExteriorWalls(nextHide);
        this.callbacks.onHideExteriorWallsChange?.(nextHide);
        break;
      }
      case 'toggle-depth-occlusion':
        if (this.depthOcclusionSupported) {
          this.depthOcclusionActive = !this.depthOcclusionActive;
          this.calibrationState = {
            ...this.calibrationState,
            depthOcclusion: this.depthOcclusionActive,
          };
          saveCalibration(this.calibrationState);
          this.syncDepthSensingMesh();
          this.callbacks.onDepthOcclusionChange?.(
            this.depthOcclusionActive,
            this.depthOcclusionSupported,
          );
          this.callbacks.onCalibrationChange?.(this.getCalibrationState());
          this.spatialMenu.setState({ depthOcclusion: this.depthOcclusionActive });
        }
        break;
      case 'adjust-opacity': {
        const nextOpacity = Math.max(
          0.12,
          Math.min(1.0, Math.round((this.calibrationState.opacity + action.delta) * 20) / 20),
        );
        this.setOpacity(nextOpacity);
        this.callbacks.onOpacityChange?.(nextOpacity);
        this.callbacks.onCalibrationChange?.(this.getCalibrationState());
        break;
      }
      case 'start-two-point-calibration':
        this.pendingWorldHitA = null;
        this.pointAMarker.visible = false;
        this.calibrationBaseline.visible = false;
        this.calibrationState = {
          ...this.calibrationState,
          mode: 'two-point',
          locked: false,
        };
        saveCalibration(this.calibrationState);
        this.callbacks.onCalibrationChange?.(this.getCalibrationState());
        this.spatialMenu.hide();
        this.statusHudMesh.visible = true;
        this.setFlash(
          `2-Pt Mode: Aim floor at ${LANDMARKS_BY_ID[this.calibrationState.landmarkA]?.shortLabel ?? 'Point A'} & pull Trigger`,
        );
        break;
      case 'start-one-point-calibration':
        this.pendingWorldHitA = null;
        this.pointAMarker.visible = false;
        this.calibrationBaseline.visible = false;
        this.calibrationState = {
          ...this.calibrationState,
          mode: 'one-point',
          locked: false,
        };
        saveCalibration(this.calibrationState);
        this.callbacks.onCalibrationChange?.(this.getCalibrationState());
        this.spatialMenu.hide();
        this.statusHudMesh.visible = true;
        this.setFlash('1-Pt Mode: Aim at floor landmark & pull Trigger');
        break;
      case 'toggle-lock':
        this.toggleAnchorLock();
        break;
      case 'reset-anchor':
        this.resetCalibrationAnchor();
        break;
      case 'teleport-room': {
        const preset =
          this.roomPresets.find((p) => p.id === action.presetId) ??
          this.roomPresets.find((p) =>
            p.label.toLowerCase().includes(action.presetId.toLowerCase()),
          );
        if (preset) {
          this.teleportVrToPreset(preset);
          this.spatialMenu.hide();
          this.statusHudMesh.visible = true;
        }
        break;
      }
      case 'close-menu':
        this.spatialMenu.hide();
        this.statusHudMesh.visible = true;
        break;
      case 'exit-xr':
        void this.exitXr();
        break;
    }
    this.hudDirty = true;
    this.spatialMenu.setState(this.buildMenuState());
  }

  private syncDepthSensingMesh(): void {
    if (typeof this.renderer.xr.getDepthSensingMesh === 'function') {
      const dm = this.renderer.xr.getDepthSensingMesh();
      if (dm) {
        dm.visible = this.activeMode === 'ar' && this.depthOcclusionSupported && this.depthOcclusionActive;
      }
    }
  }

  private setFlash(text: string): void {
    this.flashText = text;
    this.flashTimer = 4.2;
    this.hudDirty = true;
    this.spatialMenu.setState({ flashMessage: text });
  }

  private formatViewStyleLabel(style: ViewStyleMode): string {
    switch (style) {
      case 'full':
        return 'Full 3D';
      case 'cutaway':
        return '42" Cutaway';
      case 'blueprint':
        return 'AR Blueprint';
      case 'xray':
        return 'X-Ray Beams';
    }
  }

  private buildCalibrationStepLabel(): string {
    if (this.isCustomImageMode) {
      if (this.customImagePose) {
        const pct = Math.round(this.customImagePose.scale * 100);
        return this.customImageLocked
          ? `Custom 2D Plan Locked (${pct}%) · Left Stick adjusts opacity`
          : `Custom 2D Plan Placed (${pct}%) · R-Stick rotate/scale · A to lock`;
      }
      return 'Point at real floor corner & pull Right Trigger to place 2D plan';
    }

    const lmA = LANDMARKS_BY_ID[this.calibrationState.landmarkA]?.shortLabel ?? 'Point A';
    const lmB = LANDMARKS_BY_ID[this.calibrationState.landmarkB]?.shortLabel ?? 'Point B';

    if (this.calibrationState.mode === 'two-point' && this.pendingWorldHitA) {
      return `Step 2/2 · Point A (${lmA}) pinned → Aim at ${lmB} & pull Trigger`;
    }
    if (this.calibrationState.pose) {
      const errCm = (this.calibrationState.pose.errorMeters * 100).toFixed(1);
      const lockStr = this.calibrationState.locked ? 'LOCKED' : 'LIVE';
      return `${lockStr} · Scale 1:1 · Error ${errCm} cm · ${lmA} → ${lmB}`;
    }
    if (this.calibrationState.mode === 'two-point') {
      return `Step 1/2 · Aim floor reticle at ${lmA} & pull Right Trigger`;
    }
    return `1-Pt Mode · Aim floor reticle at ${lmA} & pull Right Trigger`;
  }

  private buildMenuState() {
    return {
      xrMode: (this.activeMode === 'vr' ? 'vr' : 'ar') as 'ar' | 'vr',
      plans: this.plans,
      activePlanId: this.activePlan?.id ?? '',
      previousPlanId: this.previousPlanId,
      viewStyle: this.viewStyle,
      hideExteriorWalls: this.hideExteriorWalls,
      depthOcclusion: this.depthOcclusionActive,
      depthOcclusionSupported: this.depthOcclusionSupported,
      opacity: this.calibrationState.opacity,
      calibrationMode: this.calibrationState.mode,
      calibrationStepLabel: this.buildCalibrationStepLabel(),
      calibrationLocked: this.isCustomImageMode
        ? this.customImageLocked
        : this.calibrationState.locked,
      hasCalibrationPose: this.isCustomImageMode
        ? this.customImagePose !== null
        : this.calibrationState.pose !== null,
      isCustomImageMode: this.isCustomImageMode,
      roomPresets: this.roomPresets,
      telemetry: this.lastTelemetry,
      flashMessage: this.flashText,
    };
  }

  private updateStatusHud(): void {
    const showPill = !this.spatialMenu.isVisible();
    this.statusHudMesh.visible = showPill;
    if (!showPill) return;

    if (this.hudDirty) {
      this.redrawStatusHud();
    }

    // Float gently above upper peripheral eye-line so central view stays 100% unobstructed
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpHeadQuat);
    this.tmpFwd.y = 0;
    if (this.tmpFwd.lengthSq() < 1e-4) {
      this.tmpFwd.set(0, 0, -1);
    } else {
      this.tmpFwd.normalize();
    }

    this.statusHudMesh.position
      .copy(this.tmpHeadPos)
      .addScaledVector(this.tmpFwd, 0.72);
    this.statusHudMesh.position.y += 0.29;
    this.statusHudMesh.lookAt(this.tmpHeadPos);
  }

  private redrawStatusHud(): void {
    this.hudDirty = false;
    const ctx = this.statusHudCtx;
    const W = this.statusHudCanvas.width;
    const H = this.statusHudCanvas.height;
    ctx.clearRect(0, 0, W, H);

    drawPillRoundRect(ctx, 2, 2, W - 4, H - 4, 20);
    ctx.fillStyle = 'rgba(10, 10, 9, 0.84)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle =
      this.activeMode === 'ar' && this.calibrationState.locked
        ? '#3DD68C'
        : this.activeMode === 'ar'
          ? 'rgba(76, 201, 240, 0.65)'
          : 'rgba(229, 169, 60, 0.65)';
    ctx.stroke();

    const planCode = this.isCustomImageMode
      ? 'CUSTOM 2D'
      : (this.activePlan?.id.match(/^([cv]\d+b?)/i)?.[1]?.toUpperCase() ?? 'PLAN');
    const topLine = `${this.activeMode.toUpperCase()}  ·  ${planCode}  ·  ${this.formatViewStyleLabel(this.viewStyle)}  ·  Press Y for Menu`;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 20px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.fillStyle = '#F5F4F0';
    ctx.fillText(topLine, W * 0.5, 34);

    let subLine = this.flashText;
    if (!subLine) {
      if (this.activeMode === 'ar') {
        subLine = this.buildCalibrationStepLabel();
      } else if (this.lastTelemetry) {
        subLine = `${this.lastTelemetry.roomName}  ·  ${this.lastTelemetry.ceilingLabel}`;
      } else {
        subLine = 'L-Stick Walk  ·  R-Stick 30° Turn  ·  Trigger Teleport  ·  X Flip';
      }
    }
    ctx.font = '600 17px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.fillStyle = this.flashText
      ? '#E5A93C'
      : this.activeMode === 'ar' && this.calibrationState.locked
        ? '#3DD68C'
        : '#B3AFA6';
    ctx.fillText(subLine.length > 62 ? `${subLine.slice(0, 60)}…` : subLine, W * 0.5, 78);

    this.statusHudTex.needsUpdate = true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.session) {
      void this.exitXr();
    } else {
      this.cleanupSession();
    }

    for (const item of this.controllerListeners) {
      item.ctrl.removeEventListener('connected', item.onConnected);
      item.ctrl.removeEventListener('disconnected', item.onDisconnected);
      item.ctrl.removeEventListener('selectstart', item.onSelectStart);
      item.ctrl.removeEventListener('selectend', item.onSelectEnd);
      item.ctrl.removeEventListener('select', item.onSelect);
    }
    this.controllerListeners.length = 0;

    for (const nub of this.gripVisuals) {
      nub.parent?.remove(nub);
      nub.geometry.dispose();
      (nub.material as THREE.Material).dispose();
    }

    this.spatialMenu.dispose();

    const disposeObjectTree = (obj: THREE.Object3D): void => {
      obj.traverse((child) => {
        if ('geometry' in child && child.geometry instanceof THREE.BufferGeometry) {
          child.geometry.dispose();
        }
        if ('material' in child && child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          for (const m of mats) {
            if (m instanceof THREE.Material) m.dispose();
          }
        }
      });
    };

    disposeObjectTree(this.rightLaser);
    disposeObjectTree(this.leftLaser);
    disposeObjectTree(this.menuHitDot);
    disposeObjectTree(this.arReticle);
    disposeObjectTree(this.pointAMarker);
    disposeObjectTree(this.calibrationBaseline);
    disposeObjectTree(this.vrArcLine);
    disposeObjectTree(this.vrLandingRing);
    this.statusHudTex.dispose();
    disposeObjectTree(this.statusHudMesh);

    this.scene.remove(this.xrRoot);
    this.scene.remove(this.vrRig);
  }
}
