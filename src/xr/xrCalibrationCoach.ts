import * as THREE from 'three';
import {
  CALIBRATION_PAIR_PRESETS,
  LANDMARKS_BY_ID,
  SHELL_DATA,
  formatInchesAsFeetInches,
  getLandmarkPairDistance,
} from '../data/index';
import type { LandmarkId } from '../types';

export type CalibrationPhase = 'idle' | 'two-point-a' | 'two-point-b' | 'one-point';

export type CalibrationCoachAction =
  | { type: 'select-pair'; landmarkA: LandmarkId; landmarkB: LandmarkId }
  | { type: 'redo-point-a' }
  | { type: 'toggle-cal-mode' }
  | { type: 'lock-one-point' }
  | { type: 'open-full-menu' }
  | { type: 'close-coach' };

export interface CalibrationCoachState {
  phase: CalibrationPhase;
  landmarkA: LandmarkId;
  landmarkB: LandmarkId;
  isCustomImageMode: boolean;
  hasOnePointPlaced: boolean;
  liveDistanceMeters: number | null;
  flashMessage: string;
}

export interface CalibrationCoachHit {
  hit: boolean;
  distance: number;
  point: THREE.Vector3;
  buttonId: string | null;
  action: CalibrationCoachAction | null;
}

export interface CoachDebugRegion {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  disabled: boolean;
}

interface HitRegion {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  action: CalibrationCoachAction;
  disabled?: boolean;
}

const CANVAS_W = 1024;
const CANVAS_H = 640;
const SLATE_WIDTH_M = 0.78;
const SLATE_HEIGHT_M = 0.4875; // Exact 1024:640 aspect (0.78 * 640 / 1024)
const INCH_TO_M = 0.0254;

const DISTANCE_MATCH_TOLERANCE_M = 0.45;
const FOLLOW_MAX_YAW_RAD = (46 * Math.PI) / 180;
const FOLLOW_SETTLE_YAW_RAD = (10 * Math.PI) / 180;
const FOLLOW_MIN_DIST_M = 0.55;
const FOLLOW_MAX_DIST_M = 1.65;
const FOLLOW_TARGET_DIST_M = 0.98;

const COLORS = {
  bgDeep: '#0A0A09',
  bgPanel: '#121211',
  bgCard: '#191917',
  bgCardHover: '#24231F',
  borderSubtle: 'rgba(255, 255, 255, 0.12)',
  borderStrong: 'rgba(255, 255, 255, 0.22)',
  amber: '#E5A93C',
  amberSoft: 'rgba(229, 169, 60, 0.18)',
  cyan: '#4CC9F0',
  cyanSoft: 'rgba(76, 201, 240, 0.16)',
  emerald: '#3DD68C',
  emeraldSoft: 'rgba(61, 214, 140, 0.18)',
  textPrimary: '#F5F4F0',
  textSecondary: '#BDB8AE',
  textDim: '#817C73',
};

const FONT_SANS = 'system-ui, -apple-system, "Segoe UI", Inter, sans-serif';
const FONT_MONO = 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace';

function drawRoundRect(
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

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 3 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) {
        const rest = words.slice(i).join(' ');
        lines.push(truncateText(ctx, rest, maxWidth));
        return lines;
      }
    }
  }
  if (current) {
    lines.push(truncateText(ctx, current, maxWidth));
  }
  return lines.slice(0, maxLines);
}

/**
 * Interactive Floating 3D Guided Calibration Coach for Meta Quest 3 Mixed Reality (`immersive-ar`).
 *
 * Displays a visual basement floor mini-map, 4 plain-English Quick Pair presets,
 * step-by-step exact floor-spot callouts, and a live laser distance verification bar.
 * Positioned above floor sightlines (`y = max(1.02, headY + 0.03)`) with comfort lazy-follow
 * and always-on-top transparent renderOrder (`890..892`) so opaque walls never clip it.
 */
export class XrCalibrationCoach {
  public readonly root: THREE.Group;

  private readonly backplateMesh: THREE.Mesh;
  private readonly slateMesh: THREE.Mesh;
  private readonly accentBarMesh: THREE.Mesh;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;

  private readonly regions: HitRegion[] = [];
  private state: CalibrationCoachState;
  private hoveredId: string | null = null;
  private dirty = true;
  private visible = false;
  private openAnim = 0;
  private followActive = false;
  private lastLiveBucket = '';

  // Scratch vectors/quaternions for zero-alloc per-frame comfort follow
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpToCard = new THREE.Vector3();
  private readonly tmpGoalPos = new THREE.Vector3();
  private readonly tmpLookMat = new THREE.Matrix4();
  private readonly tmpGoalQuat = new THREE.Quaternion();
  private readonly tmpLookEye = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);

  constructor(initialState: CalibrationCoachState) {
    this.state = { ...initialState };
    this.root = new THREE.Group();
    this.root.name = 'XrCalibrationCoach';
    this.root.visible = false;

    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to create 2D canvas context for XrCalibrationCoach.');
    }
    this.ctx = ctx;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.anisotropy = 8;

    // Backplate (renderOrder 890) — transparent queue + depthTest:false so walls never clip it
    const backGeo = new THREE.PlaneGeometry(SLATE_WIDTH_M + 0.016, SLATE_HEIGHT_M + 0.016);
    const backMat = new THREE.MeshBasicMaterial({
      color: 0x060605,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    this.backplateMesh = new THREE.Mesh(backGeo, backMat);
    this.backplateMesh.position.z = -0.004;
    this.backplateMesh.renderOrder = 890;
    this.backplateMesh.frustumCulled = false;
    this.root.add(this.backplateMesh);

    // Interactive CanvasTexture slate (renderOrder 891)
    const slateGeo = new THREE.PlaneGeometry(SLATE_WIDTH_M, SLATE_HEIGHT_M);
    const slateMat = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      toneMapped: false,
      side: THREE.FrontSide,
      depthTest: false,
      depthWrite: false,
    });
    this.slateMesh = new THREE.Mesh(slateGeo, slateMat);
    this.slateMesh.name = 'XrCalibrationCoachSlate';
    this.slateMesh.renderOrder = 891;
    this.slateMesh.frustumCulled = false;
    this.root.add(this.slateMesh);

    // Top architectural hairline accent strip (renderOrder 892, transparent:true for transparent queue!)
    const accentGeo = new THREE.PlaneGeometry(SLATE_WIDTH_M * 0.44, 0.004);
    const accentMat = new THREE.MeshBasicMaterial({
      color: 0x4cc9f0,
      transparent: true,
      opacity: 1.0,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    this.accentBarMesh = new THREE.Mesh(accentGeo, accentMat);
    this.accentBarMesh.position.set(0, SLATE_HEIGHT_M * 0.5 + 0.009, -0.001);
    this.accentBarMesh.renderOrder = 892;
    this.accentBarMesh.frustumCulled = false;
    this.root.add(this.accentBarMesh);

    this.render();
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public getInteractableMesh(): THREE.Mesh {
    return this.slateMesh;
  }

  public getDebugRegions(): CoachDebugRegion[] {
    return this.regions.map((r) => ({
      id: r.id,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      disabled: Boolean(r.disabled),
    }));
  }

  public setState(patch: Partial<CalibrationCoachState>): void {
    this.state = { ...this.state, ...patch };
    this.lastLiveBucket = this.computeLiveDistanceBucket(this.state.liveDistanceMeters);
    this.dirty = true;
    if (this.visible) {
      this.render();
    }
  }

  /**
   * Throttled setter for live laser distance from Point ①: redraws canvas only when
   * whole-inch display or ±0.45m match status actually changes.
   */
  public setLiveDistanceMeters(distMeters: number | null): void {
    const bucket = this.computeLiveDistanceBucket(distMeters);
    this.state.liveDistanceMeters = distMeters;
    if (bucket !== this.lastLiveBucket) {
      this.lastLiveBucket = bucket;
      this.dirty = true;
      if (this.visible) {
        this.render();
      }
    }
  }

  private computeLiveDistanceBucket(distMeters: number | null): string {
    if (distMeters === null || !Number.isFinite(distMeters)) return 'none';
    const expected = getLandmarkPairDistance(this.state.landmarkA, this.state.landmarkB);
    const matches = Math.abs(distMeters - expected.meters) <= DISTANCE_MATCH_TOLERANCE_M;
    const inchesRounded = Math.round(distMeters / INCH_TO_M);
    return `${inchesRounded}|${matches ? 'ok' : 'seek'}`;
  }

  /**
   * Summons the coach 0.98m horizontally ahead of headset yaw at `y = max(1.02, headY + 0.03)`
   * so looking downward (-15°..-55°) at the real basement floor stays 100% unobstructed.
   */
  public summon(headWorldPos: THREE.Vector3, headWorldQuat: THREE.Quaternion): void {
    this.computeGoalTransform(headWorldPos, headWorldQuat, this.tmpGoalPos, this.tmpGoalQuat);
    this.root.position.copy(this.tmpGoalPos);
    this.root.quaternion.copy(this.tmpGoalQuat);

    this.visible = true;
    this.root.visible = true;
    this.openAnim = 0;
    this.followActive = false;
    this.root.scale.setScalar(0.9);
    this.dirty = true;
    this.render();
  }

  public hide(): void {
    this.visible = false;
    this.root.visible = false;
    this.followActive = false;
    this.setHoveredId(null);
  }

  /**
   * Per-frame comfort lazy-follow:
   * - Holds rock-steady while headset yaw is within ±46° and distance is 0.55m..1.65m.
   * - Smoothly glides (`1 - exp(-dt * 4.5)`) back ahead of the viewer whenever they turn
   *   > 46° away (e.g. rotating toward Anchor ②) or walk outside 0.55m..1.65m.
   */
  public update(
    dt: number,
    headWorldPos?: THREE.Vector3,
    headWorldQuat?: THREE.Quaternion,
  ): void {
    if (!this.visible) return;

    if (this.openAnim < 1) {
      this.openAnim = Math.min(1, this.openAnim + dt / 0.14);
      const eased = 1 - Math.pow(1 - this.openAnim, 3);
      this.root.scale.setScalar(0.9 + 0.1 * eased);
    }

    if (headWorldPos && headWorldQuat) {
      this.tmpFwd.set(0, 0, -1).applyQuaternion(headWorldQuat);
      this.tmpFwd.y = 0;
      if (this.tmpFwd.lengthSq() < 1e-4) {
        this.tmpFwd.set(0, 0, -1);
      } else {
        this.tmpFwd.normalize();
      }

      this.tmpToCard.set(
        this.root.position.x - headWorldPos.x,
        0,
        this.root.position.z - headWorldPos.z,
      );
      const horizDist = this.tmpToCard.length();
      let yawDelta = Math.PI;
      if (horizDist > 1e-4) {
        this.tmpToCard.divideScalar(horizDist);
        const dot = Math.max(-1, Math.min(1, this.tmpFwd.dot(this.tmpToCard)));
        yawDelta = Math.acos(dot);
      }

      if (
        yawDelta > FOLLOW_MAX_YAW_RAD ||
        horizDist < FOLLOW_MIN_DIST_M ||
        horizDist > FOLLOW_MAX_DIST_M
      ) {
        this.followActive = true;
      }

      if (this.followActive) {
        this.computeGoalTransform(headWorldPos, headWorldQuat, this.tmpGoalPos, this.tmpGoalQuat);
        const alpha = 1 - Math.exp(-Math.max(0, dt) * 4.5);
        this.root.position.lerp(this.tmpGoalPos, alpha);
        this.root.quaternion.slerp(this.tmpGoalQuat, alpha);

        const posErr = this.root.position.distanceTo(this.tmpGoalPos);
        if (yawDelta <= FOLLOW_SETTLE_YAW_RAD && posErr < 0.04) {
          this.followActive = false;
        }
      }
    }

    if (this.dirty) {
      this.render();
    }
  }

  private computeGoalTransform(
    headWorldPos: THREE.Vector3,
    headWorldQuat: THREE.Quaternion,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion,
  ): void {
    this.tmpFwd.set(0, 0, -1).applyQuaternion(headWorldQuat);
    this.tmpFwd.y = 0;
    if (this.tmpFwd.lengthSq() < 1e-4) {
      this.tmpFwd.set(0, 0, -1);
    } else {
      this.tmpFwd.normalize();
    }

    const comfortY = Math.max(1.02, headWorldPos.y + 0.03);
    outPos.copy(headWorldPos).addScaledVector(this.tmpFwd, FOLLOW_TARGET_DIST_M);
    outPos.y = comfortY;

    // Face viewer cleanly across XZ plane
    this.tmpLookEye.set(headWorldPos.x, comfortY - 0.03, headWorldPos.z);
    this.tmpLookMat.lookAt(this.tmpLookEye, outPos, this.tmpUp);
    outQuat.setFromRotationMatrix(this.tmpLookMat);
  }

  public setHoveredId(id: string | null): void {
    if (this.hoveredId !== id) {
      this.hoveredId = id;
      this.dirty = true;
      if (this.visible) {
        this.render();
      }
    }
  }

  public intersectRay(raycaster: THREE.Raycaster): CalibrationCoachHit | null {
    if (!this.visible) return null;
    const hits = raycaster.intersectObject(this.slateMesh, false);
    if (hits.length === 0) {
      this.setHoveredId(null);
      return null;
    }

    const first = hits[0];
    const uv = first.uv;
    if (!uv) {
      this.setHoveredId(null);
      return {
        hit: true,
        distance: first.distance,
        point: first.point.clone(),
        buttonId: null,
        action: null,
      };
    }

    const cx = uv.x * CANVAS_W;
    const cy = (1 - uv.y) * CANVAS_H;

    for (let i = this.regions.length - 1; i >= 0; i -= 1) {
      const r = this.regions[i];
      if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) {
        const usableId = r.disabled ? null : r.id;
        this.setHoveredId(usableId);
        return {
          hit: true,
          distance: first.distance,
          point: first.point.clone(),
          buttonId: usableId,
          action: r.disabled ? null : r.action,
        };
      }
    }

    this.setHoveredId(null);
    return {
      hit: true,
      distance: first.distance,
      point: first.point.clone(),
      buttonId: null,
      action: null,
    };
  }

  private addButton(
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    action: CalibrationCoachAction,
    opts: {
      label: string;
      subLabel?: string;
      active?: boolean;
      accent?: 'amber' | 'cyan' | 'emerald' | 'neutral';
      disabled?: boolean;
      fontSize?: number;
    },
  ): void {
    const ctx = this.ctx;
    const hovered = !opts.disabled && this.hoveredId === id;
    const active = Boolean(opts.active);
    const accent = opts.accent ?? 'amber';

    this.regions.push({ id, x, y, w, h, action, disabled: opts.disabled });

    let fill = COLORS.bgCard;
    let stroke = COLORS.borderSubtle;
    let textColor = COLORS.textPrimary;

    if (opts.disabled) {
      fill = '#121210';
      stroke = 'rgba(255, 255, 255, 0.06)';
      textColor = COLORS.textDim;
    } else if (active) {
      if (accent === 'emerald') {
        fill = COLORS.emeraldSoft;
        stroke = COLORS.emerald;
        textColor = '#E7FFF3';
      } else if (accent === 'cyan') {
        fill = COLORS.cyanSoft;
        stroke = COLORS.cyan;
        textColor = '#EAF9FF';
      } else {
        fill = COLORS.amberSoft;
        stroke = COLORS.amber;
        textColor = '#FFF8E8';
      }
    } else if (hovered) {
      fill = COLORS.bgCardHover;
      stroke = accent === 'cyan' ? COLORS.cyan : accent === 'emerald' ? COLORS.emerald : COLORS.amber;
    }

    drawRoundRect(ctx, x, y, w, h, 10);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = active || hovered ? 2.2 : 1.25;
    ctx.strokeStyle = stroke;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fontSize = opts.fontSize ?? 17;

    if (opts.subLabel) {
      ctx.font = `600 ${fontSize}px ${FONT_SANS}`;
      ctx.fillStyle = textColor;
      ctx.fillText(truncateText(ctx, opts.label, w - 16), x + w * 0.5, y + h * 0.36);

      ctx.font = `500 13px ${FONT_MONO}`;
      ctx.fillStyle = active ? stroke : COLORS.textSecondary;
      ctx.fillText(truncateText(ctx, opts.subLabel, w - 16), x + w * 0.5, y + h * 0.72);
    } else {
      ctx.font = `600 ${fontSize}px ${FONT_SANS}`;
      ctx.fillStyle = textColor;
      ctx.fillText(truncateText(ctx, opts.label, w - 16), x + w * 0.5, y + h * 0.51);
    }
  }

  private render(): void {
    this.dirty = false;
    this.regions.length = 0;

    const ctx = this.ctx;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

    const isStep1 = this.state.phase === 'two-point-a';
    const isStep2 = this.state.phase === 'two-point-b';
    const isTwoPoint = isStep1 || isStep2;

    // Accent strip color reflects active calibration stage
    (this.accentBarMesh.material as THREE.MeshBasicMaterial).color.setHex(
      isStep2 ? 0x4cc9f0 : 0xe5a93c,
    );

    // Outer obsidian card
    drawRoundRect(ctx, 2, 2, CANVAS_W - 4, CANVAS_H - 4, 20);
    ctx.fillStyle = COLORS.bgDeep;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isStep2 ? 'rgba(76, 201, 240, 0.35)' : 'rgba(229, 169, 60, 0.32)';
    ctx.stroke();

    // =========================================================================
    // HEADER (y = 0..72)
    // =========================================================================
    const headGrad = ctx.createLinearGradient(0, 0, 0, 72);
    headGrad.addColorStop(0, '#181715');
    headGrad.addColorStop(1, '#10100E');
    drawRoundRect(ctx, 3, 3, CANVAS_W - 6, 69, 18);
    ctx.fillStyle = headGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(20, 72);
    ctx.lineTo(CANVAS_W - 20, 72);
    ctx.strokeStyle = COLORS.borderSubtle;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Badge
    drawRoundRect(ctx, 24, 17, 190, 38, 8);
    ctx.fillStyle = COLORS.cyanSoft;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = COLORS.cyan;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 14px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.cyan;
    ctx.fillText('QUEST MR ALIGNMENT', 24 + 95, 36);

    // Header Title
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 22px ${FONT_SANS}`;
    ctx.fillStyle = COLORS.textPrimary;
    ctx.fillText('Align 3D Floorplans to Your Real Basement', 230, 36);

    // Close button (top-right, exact coords from spec)
    this.addButton(
      'close-coach',
      876,
      15,
      124,
      42,
      { type: 'close-coach' },
      { label: 'Close', accent: 'neutral', fontSize: 16 },
    );

    // =========================================================================
    // QUICK PAIR STRIP (y = 84..140)
    // =========================================================================
    if (isTwoPoint && !this.state.isCustomImageMode) {
      const stripX = 24;
      const stripY = 84;
      const gap = 12;
      const pillW = 235; // 4 * 235 + 3 * 12 = 976 (24..1000)
      const pillH = 56;

      for (let i = 0; i < CALIBRATION_PAIR_PRESETS.length; i += 1) {
        const preset = CALIBRATION_PAIR_PRESETS[i];
        const px = stripX + i * (pillW + gap);
        const dist = getLandmarkPairDistance(preset.landmarkA, preset.landmarkB);
        const active =
          this.state.landmarkA === preset.landmarkA &&
          this.state.landmarkB === preset.landmarkB;
        const star = preset.badge === 'Recommended' ? ' ★' : '';

        this.addButton(
          `pair:${preset.id}`,
          px,
          stripY,
          pillW,
          pillH,
          {
            type: 'select-pair',
            landmarkA: preset.landmarkA,
            landmarkB: preset.landmarkB,
          },
          {
            label: `${preset.shortLabel}${star}`,
            subLabel: `${dist.feetInches} · ${preset.badge}`,
            active,
            accent: 'amber',
            fontSize: 16,
          },
        );
      }
    } else {
      drawRoundRect(ctx, 24, 84, 976, 56, 10);
      ctx.fillStyle = COLORS.bgPanel;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = COLORS.borderSubtle;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `600 16px ${FONT_SANS}`;
      ctx.fillStyle = COLORS.cyan;
      const bannerTxt = this.state.isCustomImageMode
        ? 'Custom 2D Image Mode — Aim the floor ring at your chosen real corner & pull Right Trigger.'
        : '1-Point Quick Mode — Click one floor landmark, then fine-rotate with Right Stick & Lock (A).';
      ctx.fillText(truncateText(ctx, bannerTxt, 940), 42, 112);
    }

    // =========================================================================
    // LEFT VISUAL BASEMENT MINI-MAP (x = 24, y = 154, w = 368, h = 402)
    // =========================================================================
    this.drawBasementMiniMap(24, 154, 368, 402, isStep1, isStep2);

    // =========================================================================
    // RIGHT STEP-BY-STEP TARGET CARD (x = 408, y = 154, w = 592, h = 402)
    // =========================================================================
    this.drawRightStepCard(408, 154, 592, 402, isStep1, isStep2);

    // =========================================================================
    // BOTTOM ACTION ROW (y = 568..620, 3 buttons, ZERO overlaps)
    // =========================================================================
    const btnY = 568;
    const btnH = 52;
    const btnW = 316;
    const btnGap = 14; // 3 * 316 + 2 * 14 = 976 (24..1000)

    this.addButton(
      'redo-point-a',
      24,
      btnY,
      btnW,
      btnH,
      { type: 'redo-point-a' },
      {
        label: '↺ Redo Point ①',
        accent: 'amber',
        disabled: !isStep2,
        fontSize: 17,
      },
    );

    this.addButton(
      'toggle-cal-mode',
      24 + btnW + btnGap,
      btnY,
      btnW,
      btnH,
      { type: 'toggle-cal-mode' },
      {
        label: isTwoPoint ? '1-Pt Quick Mode' : '2-Pt Guided Mode',
        accent: 'cyan',
        disabled: this.state.isCustomImageMode,
        fontSize: 17,
      },
    );

    if (this.state.phase === 'one-point' && this.state.hasOnePointPlaced) {
      this.addButton(
        'lock-one-point',
        24 + (btnW + btnGap) * 2,
        btnY,
        btnW,
        btnH,
        { type: 'lock-one-point' },
        {
          label: '✓ Lock Anchor (A)',
          accent: 'emerald',
          active: true,
          fontSize: 17,
        },
      );
    } else {
      this.addButton(
        'open-full-menu',
        24 + (btnW + btnGap) * 2,
        btnY,
        btnW,
        btnH,
        { type: 'open-full-menu' },
        {
          label: 'Design Menu (Y)',
          accent: 'amber',
          fontSize: 17,
        },
      );
    }

    this.texture.needsUpdate = true;
  }

  private drawBasementMiniMap(
    x: number,
    y: number,
    w: number,
    h: number,
    isStep1: boolean,
    isStep2: boolean,
  ): void {
    const ctx = this.ctx;
    const isTwoPoint = isStep1 || isStep2;
    const lmA = LANDMARKS_BY_ID[this.state.landmarkA] ?? LANDMARKS_BY_ID.fireplace_center;
    const lmB = LANDMARKS_BY_ID[this.state.landmarkB] ?? LANDMARKS_BY_ID.walkout_door;
    const pairDist = getLandmarkPairDistance(lmA.id, lmB.id);

    // Card frame
    drawRoundRect(ctx, x, y, w, h, 14);
    ctx.fillStyle = COLORS.bgPanel;
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = COLORS.borderSubtle;
    ctx.stroke();

    // Mini-map header
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 13px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.textDim;
    ctx.fillText('BASEMENT FLOOR MAP', x + 16, y + 22);

    if (isTwoPoint && !this.state.isCustomImageMode) {
      ctx.textAlign = 'right';
      ctx.font = `700 13px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.cyan;
      ctx.fillText(`${pairDist.feetInches} apart`, x + w - 16, y + 22);
    }

    // Transform inches -> map pixels
    const bw = SHELL_DATA.bounds.width;
    const bh = SHELL_DATA.bounds.height;
    const innerPadX = 28;
    const innerTop = 44;
    const innerBot = 28;
    const availW = w - innerPadX * 2;
    const availH = h - innerTop - innerBot;
    const scale = Math.min(availW / bw, availH / bh);
    const ox = x + (w - bw * scale) * 0.5;
    const oy = y + innerTop + (availH - bh * scale) * 0.5;
    const mx = (xIn: number) => ox + xIn * scale;
    const my = (yIn: number) => oy + yIn * scale;

    // 1. Perimeter walls
    ctx.save();
    ctx.strokeStyle = 'rgba(245, 244, 240, 0.56)';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (const pw of SHELL_DATA.perimeterWalls) {
      ctx.moveTo(mx(pw.x1), my(pw.y1));
      ctx.lineTo(mx(pw.x2), my(pw.y2));
    }
    ctx.stroke();

    // 2. Central Stairs + treads + label
    const st = SHELL_DATA.stairs;
    if (st) {
      const sx = mx(st.x);
      const sy = my(st.y);
      const sw = st.width * scale;
      const sh = st.height * scale;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(sx, sy, sw, sh);
      ctx.strokeStyle = 'rgba(245, 244, 240, 0.45)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(sx, sy, sw, sh);

      ctx.beginPath();
      for (let i = 1; i < 8; i += 1) {
        const ty = sy + (sh * i) / 8;
        ctx.moveTo(sx, ty);
        ctx.lineTo(sx + sw, ty);
      }
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textSecondary;
      ctx.fillText('STAIRS', sx + sw * 0.5, sy + sh + 11);
    }

    // 3. Stone Fireplace box (rotated to match shell rotationDeg) + label cleanly clear of ①/② halos
    if (SHELL_DATA.fireplace) {
      const fp = SHELL_DATA.fireplace;
      const fw = Math.max(10, fp.width * scale);
      const fd = Math.max(8, fp.depth * scale);
      const fx = mx(fp.x);
      const fy = my(fp.y);
      const fpRad = ((fp.rotationDeg ?? 0) * Math.PI) / 180;

      ctx.save();
      ctx.translate(fx, fy);
      ctx.rotate(fpRad);
      ctx.fillStyle = 'rgba(229, 169, 60, 0.28)';
      ctx.strokeStyle = COLORS.amber;
      ctx.lineWidth = 1.6;
      ctx.fillRect(-fw * 0.5, -fd * 0.5, fw, fd);
      ctx.strokeRect(-fw * 0.5, -fd * 0.5, fw, fd);
      ctx.restore();

      const halfExtentX =
        Math.abs(Math.cos(fpRad)) * fw * 0.5 + Math.abs(Math.sin(fpRad)) * fd * 0.5;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.amber;
      ctx.fillText('FIREPLACE', fx + halfExtentX + 24, fy + 24);
    }

    // 4. Exterior Windows & Cyan Sliding Door span
    for (const eo of SHELL_DATA.exteriorOpenings) {
      const rad = (eo.rotationDeg * Math.PI) / 180;
      const half = eo.width * 0.5;
      const dx = Math.cos(rad) * half;
      const dy = Math.sin(rad) * half;
      const isDoor = eo.kind === 'sliding_door';
      ctx.strokeStyle = isDoor ? COLORS.cyan : 'rgba(76, 201, 240, 0.62)';
      ctx.lineWidth = isDoor ? 4.4 : 3;
      ctx.beginPath();
      ctx.moveTo(mx(eo.x - dx), my(eo.y - dy));
      ctx.lineTo(mx(eo.x + dx), my(eo.y + dy));
      ctx.stroke();

      if (isDoor) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `700 10px ${FONT_MONO}`;
        ctx.fillStyle = COLORS.cyan;
        ctx.fillText('SLIDING DOOR', mx(eo.x) + 28, my(eo.y) + 2);
      }
    }

    // South windows caption
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 10px ${FONT_MONO}`;
    ctx.fillStyle = 'rgba(76, 201, 240, 0.78)';
    ctx.fillText('WINDOWS', mx(210), my(bh) + 14);

    // 5. Top Furnace icon + label
    const furn = SHELL_DATA.mep.furnace;
    if (furn) {
      const fx = mx(furn.x);
      const fy = my(furn.y);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.strokeStyle = 'rgba(245, 244, 240, 0.5)';
      ctx.lineWidth = 1.4;
      ctx.fillRect(fx - 9, fy - 9, 18, 18);
      ctx.strokeRect(fx - 9, fy - 9, 18, 18);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textSecondary;
      ctx.fillText('FURNACE', fx + 13, fy);
    }

    // 6. All 5 structural steel poles
    for (const pole of SHELL_DATA.structuralPoles) {
      const px = mx(pole.x);
      const py = my(pole.y);
      ctx.fillStyle = '#0A0A09';
      ctx.beginPath();
      ctx.arc(px, py, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(229, 169, 60, 0.7)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = '#F5F4F0';
      ctx.beginPath();
      ctx.arc(px, py, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // 7. Dashed baseline + bold ① and ② badges
    if (!this.state.isCustomImageMode) {
      const ax = mx(lmA.xIn);
      const ay = my(lmA.yIn);
      const bx = mx(lmB.xIn);
      const by = my(lmB.yIn);

      if (isTwoPoint) {
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = isStep2 ? COLORS.cyan : 'rgba(229, 169, 60, 0.72)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.restore();

        // Midpoint distance pill offset perpendicularly inward so it stays clear of walls, stairs & labels
        const rawMidX = (ax + bx) * 0.5;
        const rawMidY = (ay + by) * 0.5;
        const vdx = bx - ax;
        const vdy = by - ay;
        const vLen = Math.hypot(vdx, vdy) || 1;
        let nx = -vdy / vLen;
        let ny = vdx / vLen;

        // Bias normal inward toward basement interior center
        const centerX = mx(bw * 0.5);
        const centerY = my(bh * 0.5);
        if ((centerX - rawMidX) * nx + (centerY - rawMidY) * ny < 0) {
          nx = -nx;
          ny = -ny;
        }

        const nearLeftWall = rawMidX < mx(110);
        const offsetPx = nearLeftWall ? 42 : 26;
        let pillX = rawMidX + nx * offsetPx;
        let pillY = rawMidY + ny * offsetPx;

        // Avoid overlapping central staircase box; flip to opposite normal side if needed
        if (st) {
          const sx0 = mx(st.x) - 32;
          const sx1 = mx(st.x + st.width) + 32;
          const sy0 = my(st.y) - 14;
          const sy1 = my(st.y + st.height) + 18;
          if (pillX >= sx0 && pillX <= sx1 && pillY >= sy0 && pillY <= sy1) {
            pillX = rawMidX - nx * 36;
            pillY = rawMidY - ny * 36;
          }
        }

        pillX = Math.max(x + 42, Math.min(x + w - 42, pillX));
        pillY = Math.max(y + 44, Math.min(y + h - 22, pillY));

        drawRoundRect(ctx, pillX - 28, pillY - 10, 56, 20, 6);
        ctx.fillStyle = 'rgba(10, 10, 9, 0.94)';
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = isStep2 ? COLORS.cyan : COLORS.amber;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 11px ${FONT_MONO}`;
        ctx.fillStyle = COLORS.textPrimary;
        ctx.fillText(pairDist.feetInches, pillX, pillY + 0.5);

        // ② badge
        if (isStep2) {
          // Glowing double-halo Cyan in Step 2
          ctx.strokeStyle = 'rgba(76, 201, 240, 0.35)';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(bx, by, 21, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = COLORS.cyan;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(bx, by, 15.5, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = COLORS.cyan;
          ctx.beginPath();
          ctx.arc(bx, by, 12, 0, Math.PI * 2);
          ctx.fill();

          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `800 14px ${FONT_MONO}`;
          ctx.fillStyle = '#0A0A09';
          ctx.fillText('2', bx, by + 0.5);
        } else {
          // Soft Cyan badge in Step 1
          ctx.fillStyle = 'rgba(10, 10, 9, 0.9)';
          ctx.beginPath();
          ctx.arc(bx, by, 12, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = COLORS.cyan;
          ctx.lineWidth = 2.2;
          ctx.stroke();

          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `700 13px ${FONT_MONO}`;
          ctx.fillStyle = COLORS.cyan;
          ctx.fillText('2', bx, by + 0.5);
        }
      }

      // ① badge (Amber halo in Step 1 / 1-Pt; Emerald ① ✓ in Step 2)
      if (isStep2) {
        ctx.fillStyle = COLORS.emerald;
        ctx.beginPath();
        ctx.arc(ax, ay, 13.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0A0A09';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `800 12px ${FONT_MONO}`;
        ctx.fillStyle = '#0A0A09';
        ctx.fillText('1✓', ax, ay + 0.5);
      } else {
        ctx.strokeStyle = 'rgba(229, 169, 60, 0.36)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(ax, ay, 20, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = COLORS.amber;
        ctx.beginPath();
        ctx.arc(ax, ay, 13, 0, Math.PI * 2);
        ctx.fill();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `800 14px ${FONT_MONO}`;
        ctx.fillStyle = '#0A0A09';
        ctx.fillText('1', ax, ay + 0.5);
      }
    }

    ctx.restore();
  }

  private drawRightStepCard(
    x: number,
    y: number,
    w: number,
    h: number,
    isStep1: boolean,
    isStep2: boolean,
  ): void {
    const ctx = this.ctx;
    const isTwoPoint = isStep1 || isStep2;
    const lmA = LANDMARKS_BY_ID[this.state.landmarkA] ?? LANDMARKS_BY_ID.fireplace_center;
    const lmB = LANDMARKS_BY_ID[this.state.landmarkB] ?? LANDMARKS_BY_ID.walkout_door;
    const expected = getLandmarkPairDistance(lmA.id, lmB.id);

    const liveM = this.state.liveDistanceMeters;
    const liveMatches =
      isStep2 &&
      liveM !== null &&
      Number.isFinite(liveM) &&
      Math.abs(liveM - expected.meters) <= DISTANCE_MATCH_TOLERANCE_M;

    drawRoundRect(ctx, x, y, w, h, 14);
    ctx.fillStyle = COLORS.bgPanel;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = liveMatches
      ? COLORS.emerald
      : isStep2
        ? 'rgba(76, 201, 240, 0.55)'
        : 'rgba(229, 169, 60, 0.52)';
    ctx.stroke();

    const innerX = x + 22;
    const innerW = w - 44;

    // Step Progress Pills (y = 170..202)
    const pillY = y + 16;
    const pillH = 32;
    if (isTwoPoint && !this.state.isCustomImageMode) {
      // Pill 1
      drawRoundRect(ctx, innerX, pillY, 242, pillH, 8);
      ctx.fillStyle = isStep1 ? COLORS.amberSoft : COLORS.emeraldSoft;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = isStep1 ? COLORS.amber : COLORS.emerald;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 13px ${FONT_MONO}`;
      ctx.fillStyle = isStep1 ? COLORS.amber : COLORS.emerald;
      ctx.fillText(isStep2 ? '① FIRST CLICK  ✓' : '① FIRST CLICK', innerX + 121, pillY + 16);

      // Connector arrow
      ctx.fillStyle = COLORS.textDim;
      ctx.font = `700 16px ${FONT_MONO}`;
      ctx.fillText('──▸', innerX + 274, pillY + 16);

      // Pill 2
      drawRoundRect(ctx, innerX + 306, pillY, 242, pillH, 8);
      ctx.fillStyle = isStep2 ? COLORS.cyanSoft : 'rgba(255, 255, 255, 0.04)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = isStep2 ? COLORS.cyan : COLORS.borderSubtle;
      ctx.stroke();
      ctx.font = `700 13px ${FONT_MONO}`;
      ctx.fillStyle = isStep2 ? COLORS.cyan : COLORS.textDim;
      ctx.fillText('② SECOND CLICK', innerX + 306 + 121, pillY + 16);
    } else {
      drawRoundRect(ctx, innerX, pillY, innerW, pillH, 8);
      ctx.fillStyle = COLORS.cyanSoft;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = COLORS.cyan;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 13px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.cyan;
      ctx.fillText(
        this.state.isCustomImageMode
          ? 'CUSTOM 2D DATUM PLACEMENT'
          : '1-POINT QUICK PLACEMENT  ──▸  ROTATE & LOCK',
        innerX + innerW * 0.5,
        pillY + 16,
      );
    }

    // Active Stage Banner (y = 214..250)
    const bannerY = y + 60;
    const bannerH = 36;
    drawRoundRect(ctx, innerX, bannerY, innerW, bannerH, 8);
    const bannerColor = isStep2 ? COLORS.cyan : COLORS.amber;
    ctx.fillStyle = isStep2 ? COLORS.cyanSoft : COLORS.amberSoft;
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = bannerColor;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 14px ${FONT_MONO}`;
    ctx.fillStyle = bannerColor;
    const bannerText = this.state.isCustomImageMode
      ? 'AIM AMBER RING AT REAL CORNER & PULL RIGHT TRIGGER'
      : isStep1
        ? 'STEP 1 OF 2 — AIM AMBER RING ON REAL FLOOR & PULL TRIGGER'
        : isStep2
          ? 'STEP 2 OF 2 — TURN TO ②, AIM CYAN RING & PULL TRIGGER'
          : this.state.hasOnePointPlaced
            ? 'PLACED! USE RIGHT STICK TO ROTATE/NUDGE, THEN LOCK (A)'
            : 'AIM AMBER RING AT ① ON REAL FLOOR & PULL RIGHT TRIGGER';
    ctx.fillText(truncateText(ctx, bannerText, innerW - 18), innerX + innerW * 0.5, bannerY + 18);

    // Target Title + Guidance
    const targetLm = isStep2 ? lmB : lmA;
    const stepNum = isStep2 ? '②' : '①';

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 22px ${FONT_SANS}`;
    ctx.fillStyle = COLORS.textPrimary;
    const titleStr = this.state.isCustomImageMode
      ? 'Custom 2D Floorplan Origin Corner'
      : `${stepNum} ${targetLm.label}`;
    ctx.fillText(truncateText(ctx, titleStr, innerW), innerX, y + 122);

    // WHERE TO LOOK
    ctx.font = `700 12px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.textDim;
    ctx.fillText('WHERE TO LOOK:', innerX, y + 154);

    ctx.font = `500 16px ${FONT_SANS}`;
    ctx.fillStyle = COLORS.textSecondary;
    const whereStr = this.state.isCustomImageMode
      ? 'Choose the real-world room corner matching the amber datum crosshair you marked on your image.'
      : targetLm.whereInRoom;
    const whereLines = wrapTextLines(ctx, whereStr, innerW, 2);
    for (let i = 0; i < whereLines.length; i += 1) {
      ctx.fillText(whereLines[i], innerX, y + 178 + i * 22);
    }

    // EXACT FLOOR SPOT Callout Box
    const spotBoxY = y + 224;
    const spotBoxH = 98;
    drawRoundRect(ctx, innerX, spotBoxY, innerW, spotBoxH, 10);
    ctx.fillStyle = '#181816';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = isStep2 ? 'rgba(76, 201, 240, 0.4)' : 'rgba(229, 169, 60, 0.42)';
    ctx.stroke();

    ctx.font = `700 12px ${FONT_MONO}`;
    ctx.fillStyle = isStep2 ? COLORS.cyan : COLORS.amber;
    ctx.fillText('EXACT FLOOR SPOT:', innerX + 14, spotBoxY + 18);

    ctx.font = `600 16px ${FONT_SANS}`;
    ctx.fillStyle = COLORS.textPrimary;
    const spotStr = this.state.isCustomImageMode
      ? 'Pull Right Trigger on the concrete floor to pin the origin, then use Right Stick ↔ rotate / ↕ scale.'
      : targetLm.exactSpot;
    const spotLines = wrapTextLines(ctx, spotStr, innerW - 28, 3);
    for (let i = 0; i < spotLines.length; i += 1) {
      ctx.fillText(spotLines[i], innerX + 14, spotBoxY + 42 + i * 21);
    }

    // Bottom Strip inside Right Card (Next Step Preview / Live Distance Meter / 1-Pt Hint)
    const meterY = y + 334;
    const meterH = 52;
    drawRoundRect(ctx, innerX, meterY, innerW, meterH, 10);

    if (isStep2 && !this.state.isCustomImageMode) {
      ctx.fillStyle = liveMatches ? COLORS.emeraldSoft : COLORS.cyanSoft;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = liveMatches ? COLORS.emerald : COLORS.cyan;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 15px ${FONT_MONO}`;
      ctx.fillStyle = liveMatches ? COLORS.emerald : COLORS.cyan;

      let meterText: string;
      if (liveM !== null && Number.isFinite(liveM)) {
        const liveFtIn = formatInchesAsFeetInches(liveM / INCH_TO_M);
        if (liveMatches) {
          meterText = `✓ Distance matches (${liveFtIn} / ${expected.feetInches}) — Pull Right Trigger!`;
        } else {
          meterText = `Distance from ①: ${liveFtIn} · Target ~${expected.feetInches} at ${lmB.shortLabel}`;
        }
      } else {
        meterText = `Aim laser at floor near ${lmB.shortLabel} · Target ~${expected.feetInches} from ①`;
      }
      ctx.fillText(truncateText(ctx, meterText, innerW - 20), innerX + innerW * 0.5, meterY + 26);
    } else if (isStep1 && !this.state.isCustomImageMode) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = COLORS.borderSubtle;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `600 14px ${FONT_MONO}`;
      ctx.fillStyle = this.state.flashMessage ? COLORS.amber : COLORS.textSecondary;
      const nextText = this.state.flashMessage
        ? this.state.flashMessage
        : `NEXT (STEP 2): ② ${lmB.shortLabel} (${expected.feetInches} away)`;
      ctx.fillText(truncateText(ctx, nextText, innerW - 28), innerX + 14, meterY + 26);
    } else {
      ctx.fillStyle = this.state.hasOnePointPlaced ? COLORS.emeraldSoft : 'rgba(255,255,255,0.04)';
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = this.state.hasOnePointPlaced ? COLORS.emerald : COLORS.borderSubtle;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `600 14px ${FONT_MONO}`;
      ctx.fillStyle = this.state.hasOnePointPlaced ? COLORS.emerald : COLORS.textSecondary;
      const onePtHint = this.state.hasOnePointPlaced
        ? 'Use Right Stick to Rotate/Nudge, then tap Lock Anchor (A)'
        : 'Point at the floor & pull Right Trigger to drop the anchor';
      ctx.fillText(truncateText(ctx, onePtHint, innerW - 28), innerX + 14, meterY + 26);
    }
  }

  public dispose(): void {
    this.texture.dispose();
    this.backplateMesh.geometry.dispose();
    (this.backplateMesh.material as THREE.Material).dispose();
    this.slateMesh.geometry.dispose();
    (this.slateMesh.material as THREE.Material).dispose();
    this.accentBarMesh.geometry.dispose();
    (this.accentBarMesh.material as THREE.Material).dispose();
  }
}
