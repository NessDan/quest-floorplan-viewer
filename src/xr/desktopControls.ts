import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { INCH_TO_M, WALKER_EYE_M } from '../scene/materials';
import {
  getRoomSpawnPresetsMeters,
  queryWalkTelemetryMeters,
  resolveWalkStepMeters,
  snapToSafeWalkableMeters,
} from '../scene/walkCollision';
import type {
  BasementShell,
  FloorPlan,
  RoomTeleportPreset,
  WalkTelemetry,
} from '../types';

export type DesktopCameraMode = 'orbit' | 'walk';

export interface DesktopControlsCallbacks {
  onModeChange?: (mode: DesktopCameraMode) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onWalkStateChange?: (state: { crouching: boolean; noclip: boolean }) => void;
}

export interface DesktopControlsOptions {
  reducedMotion?: boolean;
  callbacks?: DesktopControlsCallbacks;
}

interface FlyTween {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startFov: number;
  endFov: number;
  elapsed: number;
  duration: number;
  targetMode: DesktopCameraMode;
}

const ORBIT_FOV = 46;
const WALK_FOV = 66;
const CROUCH_EYE_M = 1.15;
const WALK_SPEED_MPS = 1.72;
const RUN_SPEED_MPS = 3.25;
const KEY_TURN_RAD_PER_SEC = 1.75;
const MAX_PITCH_RAD = 1.42; // ~81 degrees

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function wrapAngleRad(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a <= -Math.PI) a += Math.PI * 2;
  if (a > Math.PI) a -= Math.PI * 2;
  return a;
}

/**
 * Desktop & Mobile 3D Viewport Controller supporting:
 * 1. Smooth damped Architectural Orbit Dollhouse Mode (mouse + multi-touch + eased presets)
 * 2. True-scale 5'8" (1.7272m) First-Person FPS Walk Mode (Pointer Lock non-inverted mouse look,
 *    WASD/Arrows + Shift run + C crouch + N noclip, doorway-carved wall sliding, mobile touch
 *    drag-look + virtual joystick, and collision-safe plan hot-swapping).
 */
export class DesktopViewportController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly orbit: OrbitControls;
  private readonly callbacks: DesktopControlsCallbacks;

  private mode: DesktopCameraMode = 'orbit';
  private enabled = true;
  private reducedMotion = false;
  private disposed = false;

  private shell: BasementShell | null = null;
  private plan: FloorPlan | null = null;
  private customBoundsM: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;

  // Walk state in Three.js Y-up meters:
  // camera.rotation.order = 'YXZ', rotation.y = walkYaw, rotation.x = walkPitch
  // forward = (-sin(yaw), 0, -cos(yaw)), right = (cos(yaw), 0, -sin(yaw))
  private readonly walkPos = new THREE.Vector3(4.1, WALKER_EYE_M, 8.8);
  private walkYaw = (52 * Math.PI) / 180; // Facing SW across Great Room toward fireplace & walkout
  private walkPitch = -0.04;
  private currentEyeY = WALKER_EYE_M;
  private crouching = false;
  private noclip = false;
  private hasInitializedWalkPos = false;
  private hasManualWalk = false;

  // Input state
  private readonly keysDown = new Set<string>();
  private pointerLocked = false;
  private draggingLook = false;
  private activeTouchId: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private dragMovedPx = 0;
  private virtualMoveX = 0;
  private virtualMoveY = 0;

  // Smooth camera transition
  private tween: FlyTween | null = null;

  // Scratch vectors to avoid per-frame allocations
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpLook = new THREE.Vector3();

  // Bound event listeners
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onDocumentMouseMoveBound: (e: MouseEvent) => void;
  private readonly onPointerLockChangeBound: () => void;
  private readonly onBlurBound: () => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    options: DesktopControlsOptions = {},
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.callbacks = options.callbacks ?? {};
    this.reducedMotion =
      options.reducedMotion ??
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    this.camera.rotation.order = 'YXZ';

    this.orbit = new OrbitControls(camera, domElement);
    this.orbit.enableDamping = !this.reducedMotion;
    this.orbit.dampingFactor = 0.085;
    this.orbit.enablePan = true;
    this.orbit.screenSpacePanning = false;
    this.orbit.maxPolarAngle = Math.PI * 0.488;
    this.orbit.minPolarAngle = 0.05;
    this.orbit.minDistance = 1.25;
    this.orbit.maxDistance = 44;
    this.orbit.rotateSpeed = 0.78;
    this.orbit.panSpeed = 0.85;
    this.orbit.zoomSpeed = 0.95;
    this.orbit.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };

    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onPointerMoveBound = this.handlePointerMove.bind(this);
    this.onPointerUpBound = this.handlePointerUp.bind(this);
    this.onDocumentMouseMoveBound = this.handleDocumentMouseMove.bind(this);
    this.onPointerLockChangeBound = this.handlePointerLockChange.bind(this);
    this.onBlurBound = () => {
      this.keysDown.clear();
      this.draggingLook = false;
      this.activeTouchId = null;
      this.virtualMoveX = 0;
      this.virtualMoveY = 0;
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    domElement.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    window.addEventListener('pointercancel', this.onPointerUpBound);
    document.addEventListener('mousemove', this.onDocumentMouseMoveBound);
    document.addEventListener('pointerlockchange', this.onPointerLockChangeBound);
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    this.orbit.enableDamping = !reduced;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.orbit.enabled = false;
      this.keysDown.clear();
      this.draggingLook = false;
      this.activeTouchId = null;
      this.virtualMoveX = 0;
      this.virtualMoveY = 0;
      this.exitPointerLock();
    } else {
      this.orbit.enabled = this.mode === 'orbit';
    }
  }

  public getMode(): DesktopCameraMode {
    return this.mode;
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  public isCrouching(): boolean {
    return this.crouching;
  }

  public isNoclip(): boolean {
    return this.noclip;
  }

  public wasRecentDrag(): boolean {
    return this.dragMovedPx > 6;
  }

  public setCrouching(crouching: boolean): void {
    if (this.crouching !== crouching) {
      this.crouching = crouching;
      this.callbacks.onWalkStateChange?.({ crouching: this.crouching, noclip: this.noclip });
    }
  }

  public setNoclip(noclip: boolean): void {
    if (this.noclip !== noclip) {
      this.noclip = noclip;
      this.callbacks.onWalkStateChange?.({ crouching: this.crouching, noclip: this.noclip });
    }
  }

  /** Mobile virtual joystick input: moveX in [-1, 1] (right), moveY in [-1, 1] (forward). */
  public setVirtualJoystick(moveX: number, moveY: number): void {
    this.virtualMoveX = Math.max(-1, Math.min(1, moveX));
    this.virtualMoveY = Math.max(-1, Math.min(1, moveY));
  }

  /** Mobile touch-pad input matching AppShell's (forward, right) convention. */
  public setTouchMove(forward: number, right: number): void {
    this.setVirtualJoystick(right, forward);
  }

  /** Direct pixel look delta helper for custom touch look pads (non-inverted FPS convention). */
  public addLookDelta(dxPx: number, dyPx: number, sensitivity = 0.0032): void {
    if (this.mode !== 'walk') return;
    this.tween = null;
    this.walkYaw = wrapAngleRad(this.walkYaw - dxPx * sensitivity);
    this.walkPitch = Math.max(
      -MAX_PITCH_RAD,
      Math.min(MAX_PITCH_RAD, this.walkPitch - dyPx * sensitivity),
    );
    this.hasManualWalk = true;
  }

  /**
   * Updates the active architectural shell & floorplan.
   * When switching plans while walking (or after having walked), runs `snapToSafeWalkableMeters`
   * so the walker stays in the same spot/room and NEVER gets trapped inside a newly spawned wall.
   */
  public setPlanContext(
    shell: BasementShell,
    plan: FloorPlan,
    options?: { resetCamera?: boolean; resetWalkPosition?: boolean },
  ): void {
    this.shell = shell;
    this.plan = plan;
    this.customBoundsM = null;

    const shouldPreserveSpot =
      this.hasInitializedWalkPos &&
      !options?.resetWalkPosition &&
      (this.mode === 'walk' || this.hasManualWalk);

    if (!shouldPreserveSpot) {
      const presets = getRoomSpawnPresetsMeters(shell, plan);
      const preferred =
        presets.find((p) => p.id === 'fireplace') ??
        presets.find((p) => p.id === 'stairs') ??
        presets[0];
      if (preferred) {
        this.walkPos.set(preferred.xM, this.getTargetEyeHeight(), preferred.zM);
        this.walkYaw = preferred.yawRad;
      } else {
        const safe = snapToSafeWalkableMeters(shell, plan, 4.1, 8.8);
        this.walkPos.set(safe.xM, this.getTargetEyeHeight(), safe.zM);
        this.walkYaw = (52 * Math.PI) / 180;
      }
      this.walkPitch = -0.04;
      this.hasInitializedWalkPos = true;
      this.hasManualWalk = false;
    } else if (!this.noclip) {
      // Preserve standing spot across plan swaps while guaranteeing zero wall/furniture trap
      const safe = snapToSafeWalkableMeters(shell, plan, this.walkPos.x, this.walkPos.z);
      this.walkPos.x = safe.xM;
      this.walkPos.z = safe.zM;
    }

    if (options?.resetCamera) {
      this.flyToOverview(0);
    } else if (this.mode === 'walk' && !this.tween) {
      this.applyWalkCameraTransform();
    }
  }

  /**
   * Switches controller context for a custom uploaded 2D floorplan image (centered at origin datum).
   */
  public setCustomImageContext(
    realWidthMeters: number,
    realHeightMeters: number,
    originU = 0,
    originV = 0,
  ): void {
    this.plan = null;
    const minX = -originU * realWidthMeters;
    const maxX = (1 - originU) * realWidthMeters;
    const minZ = -originV * realHeightMeters;
    const maxZ = (1 - originV) * realHeightMeters;
    this.customBoundsM = { minX, maxX, minZ, maxZ };

    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const span = Math.max(realWidthMeters, realHeightMeters, 4);

    this.walkPos.set(cx, this.getTargetEyeHeight(), cz);
    this.walkYaw = 0;
    this.walkPitch = -0.08;
    this.hasInitializedWalkPos = true;

    if (this.mode === 'orbit') {
      this.flyTo(
        new THREE.Vector3(cx - span * 0.55, span * 0.95, cz + span * 0.72),
        new THREE.Vector3(cx, 0.4, cz),
        ORBIT_FOV,
        0.38,
        'orbit',
      );
    } else {
      this.applyWalkCameraTransform();
    }
  }

  public setMode(nextMode: DesktopCameraMode): void {
    if (this.mode === nextMode && !this.tween) return;
    const prevMode = this.mode;
    this.mode = nextMode;
    this.tween = null;

    if (nextMode !== 'walk') {
      this.exitPointerLock();
      this.keysDown.clear();
      this.draggingLook = false;
      this.activeTouchId = null;
    }

    if (nextMode === 'orbit') {
      this.orbit.enabled = this.enabled;
      const target = this.getDefaultCenterMeters();
      if (prevMode === 'walk') {
        this.getWalkForwardXZ(this.tmpFwd);
        target.set(
          this.walkPos.x + this.tmpFwd.x * 2.2,
          0.9,
          this.walkPos.z + this.tmpFwd.z * 2.2,
        );
        const endPos = new THREE.Vector3(target.x - 5.2, 8.8, target.z + 6.8);
        this.flyTo(endPos, target, ORBIT_FOV, 0.36, 'orbit');
      } else {
        this.camera.fov = ORBIT_FOV;
        this.camera.updateProjectionMatrix();
      }
    } else {
      // Entering 5'8" FPS Walk mode
      this.orbit.enabled = false;
      if (this.shell && this.plan && !this.noclip) {
        const safe = snapToSafeWalkableMeters(
          this.shell,
          this.plan,
          this.walkPos.x,
          this.walkPos.z,
        );
        this.walkPos.x = safe.xM;
        this.walkPos.z = safe.zM;
      }
      this.currentEyeY = this.getTargetEyeHeight();
      this.walkPos.y = this.currentEyeY;

      this.getWalkLookDirection(this.tmpDir);
      const endTarget = this.walkPos.clone().addScaledVector(this.tmpDir, 6);
      this.flyTo(this.walkPos.clone(), endTarget, WALK_FOV, 0.32, 'walk');
    }

    this.callbacks.onModeChange?.(this.mode);
  }

  public toggleMode(): DesktopCameraMode {
    const next: DesktopCameraMode = this.mode === 'orbit' ? 'walk' : 'orbit';
    this.setMode(next);
    return next;
  }

  public flyToOverview(durationSec = 0.42): void {
    const center = this.getDefaultCenterMeters();
    const bwM = (this.shell?.bounds?.width ?? 667.82) * INCH_TO_M;
    const bhM = (this.shell?.bounds?.height ?? 661.82) * INCH_TO_M;
    const span = this.customBoundsM
      ? Math.max(
          this.customBoundsM.maxX - this.customBoundsM.minX,
          this.customBoundsM.maxZ - this.customBoundsM.minZ,
          6,
        )
      : Math.max(bwM, bhM);

    const endPos = new THREE.Vector3(
      center.x - span * 0.56,
      span * 0.84,
      center.z + span * 0.72,
    );
    const endTarget = new THREE.Vector3(center.x, 0.65, center.z);

    if (this.mode !== 'orbit') {
      this.exitPointerLock();
      this.mode = 'orbit';
      this.orbit.enabled = this.enabled;
      this.callbacks.onModeChange?.('orbit');
    }

    this.flyTo(endPos, endTarget, ORBIT_FOV, durationSec, 'orbit');
  }

  public flyToRoomPreset(
    preset: RoomTeleportPreset,
    options?: { enterWalk?: boolean; durationSec?: number },
  ): void {
    const shouldWalk = options?.enterWalk ?? this.mode === 'walk';
    this.teleportToMeters(preset.xM, preset.zM, preset.yawRad, {
      enterWalk: shouldWalk,
      durationSec: options?.durationSec ?? 0.34,
    });
  }

  public teleportToMeters(
    xM: number,
    zM: number,
    yawRad?: number,
    options?: { enterWalk?: boolean; durationSec?: number },
  ): void {
    let targetX = xM;
    let targetZ = zM;
    if (this.shell && this.plan && !this.noclip) {
      const safe = snapToSafeWalkableMeters(this.shell, this.plan, xM, zM);
      targetX = safe.xM;
      targetZ = safe.zM;
    }

    this.walkPos.set(targetX, this.getTargetEyeHeight(), targetZ);
    if (typeof yawRad === 'number' && Number.isFinite(yawRad)) {
      this.walkYaw = wrapAngleRad(yawRad);
      this.walkPitch = -0.04;
    }
    this.hasInitializedWalkPos = true;
    this.hasManualWalk = true;

    const durationSec = options?.durationSec ?? 0.3;

    if (options?.enterWalk && this.mode !== 'walk') {
      this.mode = 'walk';
      this.orbit.enabled = false;
      this.callbacks.onModeChange?.('walk');
    }

    if (this.mode === 'walk') {
      this.getWalkLookDirection(this.tmpDir);
      const endTarget = this.walkPos.clone().addScaledVector(this.tmpDir, 6);
      this.flyTo(this.walkPos.clone(), endTarget, WALK_FOV, durationSec, 'walk');
    } else {
      const target = new THREE.Vector3(targetX, 0.9, targetZ);
      const offset = this.camera.position.clone().sub(this.orbit.target);
      const dist = Math.max(4.8, Math.min(11.5, offset.length() || 7.5));
      if (offset.lengthSq() < 0.25) {
        offset.set(-4.2, 5.8, 5.4);
      }
      offset.normalize().multiplyScalar(dist);
      offset.y = Math.max(4.0, offset.y);
      const endPos = target.clone().add(offset);
      this.flyTo(endPos, target, ORBIT_FOV, durationSec, 'orbit');
    }
  }

  public requestPointerLock(): void {
    if (this.disposed || !this.enabled || this.mode !== 'walk') return;
    if (typeof document === 'undefined' || document.pointerLockElement === this.domElement) return;
    try {
      const maybePromise = this.domElement.requestPointerLock?.() as unknown as
        | Promise<void>
        | undefined;
      maybePromise?.catch?.(() => {});
    } catch {
      // Ignore rapid re-lock rejection or unsupported mobile browsers
    }
  }

  public exitPointerLock(): void {
    if (typeof document !== 'undefined' && document.pointerLockElement === this.domElement) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Returns current camera pose in canonical meter space for minimap radar and telemetry.
   * Uses the exact Three.js Y-up yaw convention: yaw=0 North (-Z), +PI/2 West (-X), -PI/2 East (+X).
   */
  public getCameraPoseMeters(): {
    xM: number;
    yM: number;
    zM: number;
    yawRad: number;
    pitchRad: number;
  } {
    if (this.mode === 'walk') {
      return {
        xM: this.walkPos.x,
        yM: this.walkPos.y,
        zM: this.walkPos.z,
        yawRad: this.walkYaw,
        pitchRad: this.walkPitch,
      };
    }

    this.camera.getWorldDirection(this.tmpDir);
    const yawRad = Math.atan2(-this.tmpDir.x, -this.tmpDir.z);
    const pitchRad = Math.asin(Math.max(-1, Math.min(1, this.tmpDir.y)));
    return {
      xM: this.orbit.target.x,
      yM: this.camera.position.y,
      zM: this.orbit.target.z,
      yawRad,
      pitchRad,
    };
  }

  public getWalkPositionMeters(): { xM: number; zM: number; yawRad: number } {
    return {
      xM: this.walkPos.x,
      zM: this.walkPos.z,
      yawRad: this.walkYaw,
    };
  }

  public getTelemetry(): WalkTelemetry | null {
    if (!this.shell || !this.plan) return null;
    const sampleX = this.mode === 'walk' ? this.walkPos.x : this.orbit.target.x;
    const sampleZ = this.mode === 'walk' ? this.walkPos.z : this.orbit.target.z;
    return queryWalkTelemetryMeters(this.shell, this.plan, sampleX, sampleZ);
  }

  public update(dtRaw: number): void {
    if (this.disposed || !this.enabled) return;
    const dt = Math.min(Math.max(dtRaw, 0), 0.05);

    // 1. Active camera fly-to tween
    if (this.tween) {
      this.tween.elapsed += dt;
      const rawT = Math.min(1, this.tween.elapsed / Math.max(0.001, this.tween.duration));
      const t = easeOutCubic(rawT);

      this.camera.position.lerpVectors(this.tween.startPos, this.tween.endPos, t);
      this.tmpLook.lerpVectors(this.tween.startTarget, this.tween.endTarget, t);
      this.orbit.target.copy(this.tmpLook);
      this.camera.fov = this.tween.startFov + (this.tween.endFov - this.tween.startFov) * t;
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(this.tmpLook);

      if (rawT >= 1) {
        const finishedMode = this.tween.targetMode;
        this.tween = null;
        if (finishedMode === 'walk') {
          this.applyWalkCameraTransform();
        } else {
          this.orbit.update();
        }
      }
      return;
    }

    // 2. Orbit mode
    if (this.mode === 'orbit') {
      this.orbit.update();
      return;
    }

    // 3. 5'8" First-Person Walk mode
    if (this.keysDown.has('KeyQ')) {
      this.walkYaw = wrapAngleRad(this.walkYaw + KEY_TURN_RAD_PER_SEC * dt);
      this.hasManualWalk = true;
    }
    if (this.keysDown.has('KeyE')) {
      this.walkYaw = wrapAngleRad(this.walkYaw - KEY_TURN_RAD_PER_SEC * dt);
      this.hasManualWalk = true;
    }

    // Forward = (-sin(yaw), 0, -cos(yaw)); Right = (cos(yaw), 0, -sin(yaw))
    this.getWalkForwardXZ(this.tmpFwd);
    this.tmpRight.set(Math.cos(this.walkYaw), 0, -Math.sin(this.walkYaw));

    let moveFwd = this.virtualMoveY;
    let moveRight = this.virtualMoveX;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) moveFwd += 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) moveFwd -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) moveRight += 1;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) moveRight -= 1;

    const inputLen = Math.hypot(moveFwd, moveRight);
    if (inputLen > 1e-3) {
      const scaleLen = inputLen > 1 ? 1 / inputLen : 1;
      const fast = this.keysDown.has('ShiftLeft') || this.keysDown.has('ShiftRight');
      const crouchFactor = this.crouching ? 0.65 : 1.0;
      const speed = (fast ? RUN_SPEED_MPS : WALK_SPEED_MPS) * crouchFactor;

      const dx = (this.tmpFwd.x * moveFwd + this.tmpRight.x * moveRight) * scaleLen * speed * dt;
      const dz = (this.tmpFwd.z * moveFwd + this.tmpRight.z * moveRight) * scaleLen * speed * dt;

      const targetX = this.walkPos.x + dx;
      const targetZ = this.walkPos.z + dz;

      if (this.shell && this.plan) {
        const resolved = resolveWalkStepMeters(
          this.shell,
          this.plan,
          this.walkPos.x,
          this.walkPos.z,
          targetX,
          targetZ,
          this.noclip,
        );
        this.walkPos.x = resolved.xM;
        this.walkPos.z = resolved.zM;
      } else if (this.customBoundsM) {
        const pad = 2.0;
        this.walkPos.x = Math.max(
          this.customBoundsM.minX - pad,
          Math.min(this.customBoundsM.maxX + pad, targetX),
        );
        this.walkPos.z = Math.max(
          this.customBoundsM.minZ - pad,
          Math.min(this.customBoundsM.maxZ + pad, targetZ),
        );
      } else {
        this.walkPos.x = targetX;
        this.walkPos.z = targetZ;
      }
      this.hasManualWalk = true;
    }

    // Smooth vertical crouch transition
    const targetEyeY = this.getTargetEyeHeight();
    if (this.reducedMotion) {
      this.currentEyeY = targetEyeY;
    } else {
      const lerpFactor = 1 - Math.exp(-14 * dt);
      this.currentEyeY += (targetEyeY - this.currentEyeY) * lerpFactor;
    }
    this.walkPos.y = this.currentEyeY;

    this.applyWalkCameraTransform();
  }

  private getTargetEyeHeight(): number {
    return this.crouching ? CROUCH_EYE_M : WALKER_EYE_M;
  }

  private getWalkForwardXZ(out: THREE.Vector3): THREE.Vector3 {
    return out.set(-Math.sin(this.walkYaw), 0, -Math.cos(this.walkYaw));
  }

  private getWalkLookDirection(out: THREE.Vector3): THREE.Vector3 {
    const cosP = Math.cos(this.walkPitch);
    return out
      .set(-Math.sin(this.walkYaw) * cosP, Math.sin(this.walkPitch), -Math.cos(this.walkYaw) * cosP)
      .normalize();
  }

  private applyWalkCameraTransform(): void {
    this.camera.position.copy(this.walkPos);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.walkPitch, this.walkYaw, 0, 'YXZ');
    this.getWalkLookDirection(this.tmpDir);
    this.orbit.target.copy(this.walkPos).addScaledVector(this.tmpDir, 4);
  }

  private getDefaultCenterMeters(): THREE.Vector3 {
    if (this.customBoundsM) {
      return new THREE.Vector3(
        (this.customBoundsM.minX + this.customBoundsM.maxX) * 0.5,
        0.5,
        (this.customBoundsM.minZ + this.customBoundsM.maxZ) * 0.5,
      );
    }
    const bwM = (this.shell?.bounds?.width ?? 667.82) * INCH_TO_M;
    const bhM = (this.shell?.bounds?.height ?? 661.82) * INCH_TO_M;
    return new THREE.Vector3(bwM * 0.48, 0.7, bhM * 0.52);
  }

  private flyTo(
    endPos: THREE.Vector3,
    endTarget: THREE.Vector3,
    endFov: number,
    durationSec: number,
    targetMode: DesktopCameraMode,
  ): void {
    if (this.reducedMotion || durationSec <= 0) {
      this.camera.position.copy(endPos);
      this.orbit.target.copy(endTarget);
      this.camera.fov = endFov;
      this.camera.updateProjectionMatrix();
      if (targetMode === 'walk') {
        this.applyWalkCameraTransform();
      } else {
        this.camera.lookAt(endTarget);
        this.orbit.update();
      }
      this.tween = null;
      return;
    }

    this.camera.getWorldDirection(this.tmpDir);
    const startTarget =
      this.mode === 'orbit'
        ? this.orbit.target.clone()
        : this.camera.position.clone().addScaledVector(this.tmpDir, 6);

    this.tween = {
      startPos: this.camera.position.clone(),
      endPos: endPos.clone(),
      startTarget,
      endTarget: endTarget.clone(),
      startFov: this.camera.fov,
      endFov,
      elapsed: 0,
      duration: durationSec,
      targetMode,
    };
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.disposed || !this.enabled || this.mode !== 'walk') return;
    if (isEditableElement(e.target)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const code = e.code;
    if (code === 'KeyC' && !e.repeat) {
      this.setCrouching(!this.crouching);
      return;
    }
    if (code === 'KeyN' && !e.repeat) {
      this.setNoclip(!this.noclip);
      return;
    }

    if (
      code === 'KeyW' ||
      code === 'KeyA' ||
      code === 'KeyS' ||
      code === 'KeyD' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'ShiftLeft' ||
      code === 'ShiftRight' ||
      code === 'KeyQ' ||
      code === 'KeyE'
    ) {
      this.tween = null;
      this.keysDown.add(code);
      if (code.startsWith('Arrow')) {
        e.preventDefault();
      }
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keysDown.delete(e.code);
  }

  private handlePointerLockChange(): void {
    const locked = document.pointerLockElement === this.domElement;
    if (this.pointerLocked !== locked) {
      this.pointerLocked = locked;
      if (locked) {
        this.draggingLook = false;
        this.tween = null;
      }
      this.callbacks.onPointerLockChange?.(locked);
    }
  }

  /**
   * Non-inverted FPS pointer-lock mouse look:
   * - Mouse right (movementX > 0) => yaw decreases => camera turns right (+X from -Z)
   * - Mouse up (movementY < 0) => pitch increases => camera looks up (+Y)
   */
  private handleDocumentMouseMove(e: MouseEvent): void {
    if (this.disposed || !this.enabled || this.mode !== 'walk') return;
    if (!this.pointerLocked && document.pointerLockElement !== this.domElement) return;

    const mx = e.movementX ?? 0;
    const my = e.movementY ?? 0;
    if (Math.abs(mx) > 360 || Math.abs(my) > 360) return;

    const sensitivity = 0.0022;
    this.tween = null;
    this.walkYaw = wrapAngleRad(this.walkYaw - mx * sensitivity);
    this.walkPitch = Math.max(
      -MAX_PITCH_RAD,
      Math.min(MAX_PITCH_RAD, this.walkPitch - my * sensitivity),
    );
    this.hasManualWalk = true;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.disposed || !this.enabled) return;
    this.dragMovedPx = 0;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    if (this.mode === 'walk') {
      if (e.pointerType === 'mouse' && e.button === 0) {
        this.tween = null;
        this.requestPointerLock();
        if (!this.pointerLocked) {
          this.draggingLook = true;
        }
      } else if (e.pointerType === 'touch' && this.activeTouchId === null) {
        this.tween = null;
        this.activeTouchId = e.pointerId;
        this.draggingLook = true;
      }
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.disposed || !this.enabled || this.pointerLocked) return;
    if (this.mode === 'walk') {
      if (!this.draggingLook) return;
      if (e.pointerType === 'touch' && e.pointerId !== this.activeTouchId) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.dragMovedPx += Math.hypot(dx, dy);
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      const sensitivity = e.pointerType === 'touch' ? 0.0042 : 0.003;
      this.walkYaw = wrapAngleRad(this.walkYaw - dx * sensitivity);
      this.walkPitch = Math.max(
        -MAX_PITCH_RAD,
        Math.min(MAX_PITCH_RAD, this.walkPitch - dy * sensitivity),
      );
      this.hasManualWalk = true;
    } else {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.dragMovedPx += Math.hypot(dx, dy);
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.pointerType === 'touch' && e.pointerId === this.activeTouchId) {
      this.activeTouchId = null;
      this.draggingLook = false;
    } else if (e.pointerType !== 'touch') {
      this.draggingLook = false;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.exitPointerLock();
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    window.removeEventListener('pointercancel', this.onPointerUpBound);
    document.removeEventListener('mousemove', this.onDocumentMouseMoveBound);
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);
    this.orbit.dispose();
  }
}
