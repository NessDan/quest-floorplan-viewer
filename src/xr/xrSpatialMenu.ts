import * as THREE from 'three';
import { CRITIQUES_BY_ID, FEATURED_PLAN_IDS } from '../data/index';
import type {
  FloorPlan,
  RoomTeleportPreset,
  ViewStyleMode,
  WalkTelemetry,
} from '../types';

export type SpatialMenuAction =
  | { type: 'select-plan'; planId: string }
  | { type: 'prev-plan' }
  | { type: 'next-plan' }
  | { type: 'flip-ab' }
  | { type: 'set-view-style'; viewStyle: ViewStyleMode }
  | { type: 'toggle-hide-exterior' }
  | { type: 'toggle-depth-occlusion' }
  | { type: 'adjust-opacity'; delta: number }
  | { type: 'start-two-point-calibration' }
  | { type: 'start-one-point-calibration' }
  | { type: 'toggle-lock' }
  | { type: 'reset-anchor' }
  | { type: 'teleport-room'; presetId: string }
  | { type: 'close-menu' }
  | { type: 'exit-xr' };

export interface SpatialMenuState {
  xrMode: 'ar' | 'vr';
  plans: readonly FloorPlan[];
  activePlanId: string;
  previousPlanId: string | null;
  viewStyle: ViewStyleMode;
  hideExteriorWalls: boolean;
  depthOcclusion: boolean;
  depthOcclusionSupported: boolean;
  opacity: number;
  calibrationMode: 'two-point' | 'one-point';
  calibrationStepLabel: string;
  calibrationLocked: boolean;
  hasCalibrationPose: boolean;
  landmarkAShort?: string;
  landmarkBShort?: string;
  isCustomImageMode: boolean;
  roomPresets: readonly RoomTeleportPreset[];
  telemetry: WalkTelemetry | null;
  flashMessage: string;
}

export interface SpatialMenuHit {
  hit: boolean;
  distance: number;
  point: THREE.Vector3;
  buttonId: string | null;
  action: SpatialMenuAction | null;
}

interface HitRegion {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  action: SpatialMenuAction;
  disabled?: boolean;
}

const CANVAS_W = 1024;
const CANVAS_H = 768;
const SLATE_WIDTH_M = 0.84;
const SLATE_HEIGHT_M = SLATE_WIDTH_M * (CANVAS_H / CANVAS_W);

const COLORS = {
  bgDeep: '#0A0A09',
  bgPanel: '#121211',
  bgCard: '#191917',
  bgCardHover: '#23221E',
  bgCardActive: 'rgba(229, 169, 60, 0.16)',
  borderSubtle: 'rgba(255, 255, 255, 0.11)',
  borderStrong: 'rgba(255, 255, 255, 0.22)',
  amber: '#E5A93C',
  amberSoft: 'rgba(229, 169, 60, 0.22)',
  cyan: '#4CC9F0',
  cyanSoft: 'rgba(76, 201, 240, 0.16)',
  emerald: '#3DD68C',
  emeraldSoft: 'rgba(61, 214, 140, 0.18)',
  coral: '#F06A5E',
  textPrimary: '#F5F4F0',
  textSecondary: '#B3AFA6',
  textDim: '#7C7870',
};

const FONT_SANS = 'system-ui, -apple-system, "Segoe UI", Inter, sans-serif';
const FONT_MONO = 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace';

const DEFAULT_VR_TELEPORT_PILLS: readonly { id: string; label: string }[] = [
  { id: 'stairs', label: 'Stairs' },
  { id: 'kitchen', label: 'Kitchen' },
  { id: 'fireplace', label: 'Fireplace' },
  { id: 'walkout', label: 'Walkout' },
  { id: 'office', label: 'Office' },
  { id: 'master', label: 'Master' },
];

const VIEW_STYLES: readonly { id: ViewStyleMode; label: string; sub: string }[] = [
  { id: 'full', label: 'Full 3D', sub: '9 ft Walls' },
  { id: 'cutaway', label: '42" Cutaway', sub: 'Dollhouse' },
  { id: 'blueprint', label: 'AR Blueprint', sub: 'Floor Tape' },
  { id: 'xray', label: 'X-Ray Beams', sub: 'MEP & Poles' },
];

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

function getPlanShortCode(plan: FloorPlan): string {
  const match = plan.id.match(/^([cv]\d+[a-z]?)(?:-|$)/i);
  if (match) return match[1].toLowerCase();
  const dash = plan.name.split('—')[0]?.trim();
  if (dash && dash.length <= 6) return dash;
  return plan.id.slice(0, 6);
}

function getPlanShortTitle(plan: FloorPlan): string {
  const parts = plan.name.split('—');
  const raw = parts.length > 1 ? parts.slice(1).join('—').trim() : plan.name;
  return raw.length > 26 ? `${raw.slice(0, 24).trimEnd()}…` : raw;
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 3 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

/**
 * Interactive In-Headset 3D Floating Spatial Menu Slate for Meta Quest 3 (AR & VR).
 * Renders a crisp 1024×768 obsidian-and-amber CanvasTexture with UV-mapped hit regions
 * intersected directly by Quest controller rays or hand-tracking pinch rays.
 */
export class XrSpatialMenu {
  public readonly root: THREE.Group;

  private readonly slateMesh: THREE.Mesh;
  private readonly backplateMesh: THREE.Mesh;
  private readonly accentBarMesh: THREE.Mesh;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;

  private readonly regions: HitRegion[] = [];
  private state: SpatialMenuState;
  private hoveredId: string | null = null;
  private dirty = true;
  private visible = false;
  private openAnim = 0;

  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpLookTarget = new THREE.Vector3();

  constructor(initialState: SpatialMenuState) {
    this.state = { ...initialState };
    this.root = new THREE.Group();
    this.root.name = 'XrSpatialMenu';
    this.root.visible = false;

    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to create 2D canvas context for XrSpatialMenu.');
    }
    this.ctx = ctx;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.anisotropy = 8;

    // Subtle dark obsidian glass backing plate behind canvas for spatial depth
    // Always-on-top: transparent queue + depthTest:false + ascending high renderOrder
    // guarantees 100%-opaque walls can NEVER clip the floating slate.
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
    this.backplateMesh.renderOrder = 900;
    this.backplateMesh.frustumCulled = false;
    this.root.add(this.backplateMesh);

    // Primary interactive CanvasTexture slate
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
    this.slateMesh.name = 'XrSpatialMenuSlate';
    this.slateMesh.renderOrder = 901;
    this.slateMesh.frustumCulled = false;
    this.root.add(this.slateMesh);

    // Architectural amber top hairline accent strip (MUST be transparent:true to sort in transparent queue)
    const accentGeo = new THREE.PlaneGeometry(SLATE_WIDTH_M * 0.42, 0.004);
    const accentMat = new THREE.MeshBasicMaterial({
      color: 0xe5a93c,
      transparent: true,
      opacity: 1.0,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    this.accentBarMesh = new THREE.Mesh(accentGeo, accentMat);
    this.accentBarMesh.position.set(0, SLATE_HEIGHT_M * 0.5 + 0.009, -0.001);
    this.accentBarMesh.renderOrder = 902;
    this.accentBarMesh.frustumCulled = false;
    this.root.add(this.accentBarMesh);

    this.render();
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setState(patch: Partial<SpatialMenuState>): void {
    this.state = { ...this.state, ...patch };
    this.dirty = true;
    if (this.visible) {
      this.render();
    }
  }

  public getInteractableMesh(): THREE.Mesh {
    return this.slateMesh;
  }

  /**
   * Smoothly summons the spatial menu 0.95m in front of the headset at chest/eye comfort height,
   * oriented toward the viewer's yaw so it is instantly readable without blocking prior sightlines.
   */
  public summonInFrontOf(headWorldPos: THREE.Vector3, headWorldQuat: THREE.Quaternion): void {
    this.tmpFwd.set(0, 0, -1).applyQuaternion(headWorldQuat);
    this.tmpFwd.y = 0;
    if (this.tmpFwd.lengthSq() < 1e-4) {
      this.tmpFwd.set(0, 0, -1);
    } else {
      this.tmpFwd.normalize();
    }

    const comfortY = Math.max(0.85, headWorldPos.y - 0.11);
    this.tmpTargetPos.copy(headWorldPos).addScaledVector(this.tmpFwd, 0.95);
    this.tmpTargetPos.y = comfortY;

    this.root.position.copy(this.tmpTargetPos);
    this.tmpLookTarget.set(headWorldPos.x, comfortY + 0.09, headWorldPos.z);
    this.root.lookAt(this.tmpLookTarget);

    this.visible = true;
    this.root.visible = true;
    this.openAnim = 0;
    this.root.scale.setScalar(0.88);
    this.dirty = true;
    this.render();
  }

  public hide(): void {
    this.visible = false;
    this.root.visible = false;
    this.setHoveredId(null);
  }

  public toggle(headWorldPos: THREE.Vector3, headWorldQuat: THREE.Quaternion): boolean {
    if (this.visible) {
      this.hide();
      return false;
    }
    this.summonInFrontOf(headWorldPos, headWorldQuat);
    return true;
  }

  public update(dt: number): void {
    if (!this.visible) return;
    if (this.openAnim < 1) {
      this.openAnim = Math.min(1, this.openAnim + dt / 0.14);
      const eased = 1 - Math.pow(1 - this.openAnim, 3);
      const s = 0.88 + 0.12 * eased;
      this.root.scale.setScalar(s);
    }
    if (this.dirty) {
      this.render();
    }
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

  /**
   * Intersects a controller or hand ray against the spatial slate, updates button hover highlight,
   * and returns the matched button action if any.
   */
  public intersectRay(raycaster: THREE.Raycaster): SpatialMenuHit | null {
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

  private getFeaturedPlans(): FloorPlan[] {
    const byId = new Map(this.state.plans.map((p) => [p.id, p]));
    const out: FloorPlan[] = [];
    for (const id of FEATURED_PLAN_IDS) {
      const found = byId.get(id);
      if (found) out.push(found);
    }
    if (out.length < 8) {
      for (const p of this.state.plans) {
        if (out.length >= 8) break;
        if (!out.some((x) => x.id === p.id)) out.push(p);
      }
    }
    return out.slice(0, 8);
  }

  private addButton(
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    action: SpatialMenuAction,
    opts: {
      label: string;
      subLabel?: string;
      active?: boolean;
      accent?: 'amber' | 'cyan' | 'emerald' | 'coral' | 'neutral';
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
      fill = '#131311';
      stroke = 'rgba(255,255,255,0.06)';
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
      } else if (accent === 'coral') {
        fill = 'rgba(240, 106, 94, 0.18)';
        stroke = COLORS.coral;
        textColor = '#FFEAE8';
      } else {
        fill = COLORS.bgCardActive;
        stroke = COLORS.amber;
        textColor = '#FFF8E8';
      }
    } else if (hovered) {
      fill = COLORS.bgCardHover;
      stroke = accent === 'cyan' ? COLORS.cyan : COLORS.amber;
    }

    drawRoundRect(ctx, x, y, w, h, 10);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = active || hovered ? 2.2 : 1.25;
    ctx.strokeStyle = stroke;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fontSize = opts.fontSize ?? 19;

    if (opts.subLabel) {
      ctx.font = `600 ${fontSize}px ${FONT_SANS}`;
      ctx.fillStyle = textColor;
      ctx.fillText(truncateText(ctx, opts.label, w - 16), x + w * 0.5, y + h * 0.37);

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

    // Outer obsidian glass frame
    drawRoundRect(ctx, 2, 2, CANVAS_W - 4, CANVAS_H - 4, 22);
    ctx.fillStyle = COLORS.bgDeep;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.stroke();

    // Subtle top architectural bar gradient
    const headerGrad = ctx.createLinearGradient(0, 0, 0, 88);
    headerGrad.addColorStop(0, '#171614');
    headerGrad.addColorStop(1, '#10100E');
    drawRoundRect(ctx, 3, 3, CANVAS_W - 6, 84, 20);
    ctx.fillStyle = headerGrad;
    ctx.fill();

    // Header divider line
    ctx.beginPath();
    ctx.moveTo(20, 86);
    ctx.lineTo(CANVAS_W - 20, 86);
    ctx.strokeStyle = COLORS.borderSubtle;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Active plan metadata
    const activeIdx = this.state.plans.findIndex((p) => p.id === this.state.activePlanId);
    const activePlan = activeIdx >= 0 ? this.state.plans[activeIdx] : this.state.plans[0];
    const activeCritique = activePlan ? CRITIQUES_BY_ID[activePlan.id] : undefined;

    // Mode badge (top-left)
    const isAr = this.state.xrMode === 'ar';
    drawRoundRect(ctx, 26, 22, 134, 42, 8);
    ctx.fillStyle = isAr ? COLORS.cyanSoft : COLORS.amberSoft;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isAr ? COLORS.cyan : COLORS.amber;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 15px ${FONT_MONO}`;
    ctx.fillStyle = isAr ? COLORS.cyan : COLORS.amber;
    ctx.fillText(isAr ? 'QUEST MR AR' : 'FULL 3D VR', 26 + 67, 43);

    // Active plan title + score in header
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 22px ${FONT_SANS}`;
    ctx.fillStyle = COLORS.textPrimary;
    const headerTitle = this.state.isCustomImageMode
      ? 'Custom 2D Floorplan Image Overlay'
      : activePlan
        ? truncateText(ctx, activePlan.name, 535)
        : 'Spatial Floorplan XR';
    ctx.fillText(headerTitle, 178, 34);

    ctx.font = `500 14px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.textSecondary;
    const planCounter =
      this.state.plans.length > 0 && activeIdx >= 0
        ? `PLAN ${activeIdx + 1}/${this.state.plans.length}`
        : 'CUSTOM';
    const scorePart = activeCritique
      ? `  ·  CRITIC ${activeCritique.overallScore.toFixed(2)} (${activeCritique.grade})`
      : '';
    ctx.fillText(`${planCounter}${scorePart}`, 178, 62);

    // Close / Hide button (top-right)
    this.addButton(
      'close-menu',
      854,
      21,
      144,
      44,
      { type: 'close-menu' },
      { label: 'Hide  (Y)', accent: 'neutral', fontSize: 16 },
    );

    // =========================================================================
    // SECTION 1: QUICK FLOORPLAN SWITCHER (Featured 8 + Prev/Next + A<->B Flip)
    // =========================================================================
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 13px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.textDim;
    ctx.fillText('QUICK SWITCH DESIGNS  (ANCHOR STAYS LOCKED ON FLOOR)', 28, 114);

    // Navigation & A<->B Flip controls aligned on section header row
    this.addButton(
      'prev-plan',
      588,
      96,
      116,
      36,
      { type: 'prev-plan' },
      { label: '← Prev', accent: 'neutral', fontSize: 16 },
    );
    this.addButton(
      'next-plan',
      714,
      96,
      116,
      36,
      { type: 'next-plan' },
      { label: 'Next →', accent: 'neutral', fontSize: 16 },
    );
    this.addButton(
      'flip-ab',
      840,
      96,
      158,
      36,
      { type: 'flip-ab' },
      {
        label: 'A↔B Flip (X)',
        accent: 'amber',
        active: Boolean(this.state.previousPlanId),
        fontSize: 16,
      },
    );

    // 4×2 Featured Plan Card Grid
    const featured = this.getFeaturedPlans();
    const gridX = 26;
    const gridY = 144;
    const cardW = 234;
    const cardH = 84;
    const gapX = 12;
    const gapY = 12;

    for (let i = 0; i < featured.length; i += 1) {
      const plan = featured[i];
      const col = i % 4;
      const row = Math.floor(i / 4);
      const cx = gridX + col * (cardW + gapX);
      const cy = gridY + row * (cardH + gapY);
      const id = `plan:${plan.id}`;
      const isSelected = !this.state.isCustomImageMode && plan.id === this.state.activePlanId;
      const hovered = this.hoveredId === id;
      const critique = CRITIQUES_BY_ID[plan.id];

      this.regions.push({
        id,
        x: cx,
        y: cy,
        w: cardW,
        h: cardH,
        action: { type: 'select-plan', planId: plan.id },
      });

      drawRoundRect(ctx, cx, cy, cardW, cardH, 11);
      ctx.fillStyle = isSelected
        ? COLORS.bgCardActive
        : hovered
          ? COLORS.bgCardHover
          : COLORS.bgCard;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.4 : hovered ? 2 : 1.2;
      ctx.strokeStyle = isSelected
        ? COLORS.amber
        : hovered
          ? COLORS.amber
          : COLORS.borderSubtle;
      ctx.stroke();

      // Short code pill (top-left of card)
      const shortCode = getPlanShortCode(plan).toUpperCase();
      drawRoundRect(ctx, cx + 11, cy + 10, 52, 24, 6);
      ctx.fillStyle = isSelected ? COLORS.amber : 'rgba(255,255,255,0.08)';
      ctx.fill();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 13px ${FONT_MONO}`;
      ctx.fillStyle = isSelected ? '#0A0A09' : COLORS.textPrimary;
      ctx.fillText(shortCode, cx + 11 + 26, cy + 22);

      // Critic score badge (top-right of card)
      if (critique) {
        const isTop = critique.overallScore >= 9.0;
        const badgeText = `${critique.overallScore.toFixed(2)} ${critique.grade}`;
        drawRoundRect(ctx, cx + cardW - 96, cy + 10, 85, 24, 6);
        ctx.fillStyle = isTop ? COLORS.emeraldSoft : 'rgba(255,255,255,0.06)';
        ctx.fill();
        ctx.font = `700 12px ${FONT_MONO}`;
        ctx.fillStyle = isTop ? COLORS.emerald : COLORS.textSecondary;
        ctx.fillText(badgeText, cx + cardW - 96 + 42.5, cy + 22);
      }

      // Plan title (bottom half of card)
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `600 15px ${FONT_SANS}`;
      ctx.fillStyle = isSelected ? '#FFF9ED' : COLORS.textPrimary;
      const titleLine = truncateText(ctx, getPlanShortTitle(plan), cardW - 22);
      ctx.fillText(titleLine, cx + 12, cy + 58);
    }

    // =========================================================================
    // SECTION 2: VIEW STYLE (Full 3D · 42" Cutaway · AR Blueprint · X-Ray)
    // =========================================================================
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 13px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.textDim;
    ctx.fillText('VISUALIZATION STYLE  (B BUTTON CYCLES)', 28, 355);

    const vsW = 234;
    const vsH = 58;
    const vsY = 374;
    for (let i = 0; i < VIEW_STYLES.length; i += 1) {
      const vs = VIEW_STYLES[i];
      const vx = 26 + i * (vsW + 12);
      this.addButton(
        `view:${vs.id}`,
        vx,
        vsY,
        vsW,
        vsH,
        { type: 'set-view-style', viewStyle: vs.id },
        {
          label: vs.label,
          subLabel: vs.sub,
          active: this.state.viewStyle === vs.id,
          accent: vs.id === 'xray' || vs.id === 'blueprint' ? 'cyan' : 'amber',
          fontSize: 18,
        },
      );
    }

    // =========================================================================
    // SECTION 3: AR PASSTHROUGH & CALIBRATION  OR  VR TELEPORT & CONTROLS
    // =========================================================================
    if (isAr) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `700 13px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textDim;
      ctx.fillText('QUEST 3 PASSTHROUGH & LANDMARK CALIBRATION', 28, 456);

      // Row A: Hide Exterior Walls | Depth Occlusion | Opacity - / readout / +
      this.addButton(
        'toggle-ext',
        26,
        474,
        296,
        58,
        { type: 'toggle-hide-exterior' },
        {
          label: `Hide Real Ext. Walls: ${this.state.hideExteriorWalls ? 'ON' : 'OFF'}`,
          subLabel: this.state.hideExteriorWalls
            ? 'Real windows & hearth show through'
            : 'Showing virtual exterior shell',
          active: this.state.hideExteriorWalls,
          accent: 'emerald',
          fontSize: 17,
        },
      );

      const depthLabel = !this.state.depthOcclusionSupported
        ? 'Depth Occlusion: N/A'
        : `Depth Occlusion: ${this.state.depthOcclusion ? 'ON' : 'OFF'}`;
      this.addButton(
        'toggle-depth',
        334,
        474,
        286,
        58,
        { type: 'toggle-depth-occlusion' },
        {
          label: depthLabel,
          subLabel: this.state.depthOcclusionSupported
            ? 'Real objects occlude virtual walls'
            : 'Enable before entering AR session',
          active: this.state.depthOcclusion && this.state.depthOcclusionSupported,
          accent: 'cyan',
          disabled: !this.state.depthOcclusionSupported,
          fontSize: 17,
        },
      );

      this.addButton(
        'opacity-down',
        632,
        474,
        104,
        58,
        { type: 'adjust-opacity', delta: -0.1 },
        { label: 'Opacity −', accent: 'neutral', fontSize: 16 },
      );

      // Opacity numeric display box
      drawRoundRect(ctx, 746, 474, 136, 58, 10);
      ctx.fillStyle = COLORS.bgPanel;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = COLORS.borderSubtle;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 22px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textPrimary;
      ctx.fillText(`${Math.round(this.state.opacity * 100)}%`, 746 + 68, 496);
      ctx.font = `500 12px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textDim;
      ctx.fillText('AR OPACITY', 746 + 68, 519);

      this.addButton(
        'opacity-up',
        892,
        474,
        106,
        58,
        { type: 'adjust-opacity', delta: 0.1 },
        { label: 'Opacity +', accent: 'neutral', fontSize: 16 },
      );

      // Row B: 2-Pt Calibrate | 1-Pt Place | Lock/Unlock Anchor | Reset Anchor
      const twoPtSubLabel =
        this.state.landmarkAShort && this.state.landmarkBShort
          ? `① ${this.state.landmarkAShort} → ② ${this.state.landmarkBShort}`
          : 'Guided visual map & 2-step setup';
      this.addButton(
        'cal-two-point',
        26,
        546,
        244,
        58,
        { type: 'start-two-point-calibration' },
        {
          label: '2-Pt Calibrate',
          subLabel: twoPtSubLabel,
          active: this.state.calibrationMode === 'two-point' && !this.state.calibrationLocked,
          accent: 'amber',
          fontSize: 18,
        },
      );

      this.addButton(
        'cal-one-point',
        282,
        546,
        214,
        58,
        { type: 'start-one-point-calibration' },
        {
          label: '1-Pt Quick Place',
          subLabel: 'Point & rotate stick',
          active: this.state.calibrationMode === 'one-point' && !this.state.calibrationLocked,
          accent: 'cyan',
          fontSize: 17,
        },
      );

      this.addButton(
        'toggle-lock',
        508,
        546,
        280,
        58,
        { type: 'toggle-lock' },
        {
          label: this.state.calibrationLocked ? '● Anchor Locked (A)' : 'Lock Anchor (A)',
          subLabel: this.state.calibrationLocked
            ? 'Tap to unlock fine-tuning'
            : 'Pin floor pose across swaps',
          active: this.state.calibrationLocked,
          accent: 'emerald',
          disabled: !this.state.hasCalibrationPose,
          fontSize: 17,
        },
      );

      this.addButton(
        'reset-anchor',
        800,
        546,
        198,
        58,
        { type: 'reset-anchor' },
        {
          label: 'Reset Anchor',
          subLabel: 'Clear saved pose',
          accent: 'coral',
          disabled: !this.state.hasCalibrationPose,
          fontSize: 17,
        },
      );

      // Status Telemetry Bar
      drawRoundRect(ctx, 26, 618, 972, 64, 10);
      ctx.fillStyle = COLORS.bgPanel;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = this.state.calibrationLocked ? COLORS.emerald : COLORS.borderSubtle;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `600 16px ${FONT_MONO}`;
      ctx.fillStyle = this.state.flashMessage
        ? COLORS.amber
        : this.state.calibrationLocked
          ? COLORS.emerald
          : COLORS.cyan;
      const statusText = this.state.flashMessage || this.state.calibrationStepLabel;
      ctx.fillText(truncateText(ctx, statusText, 936), 44, 650);
    } else {
      // VR MODE: Room Teleport Pills + VR Controls
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `700 13px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textDim;
      ctx.fillText('ROOM TELEPORT  (OR AIM FLOOR & PULL RIGHT TRIGGER)', 28, 456);

      const pills = this.resolveVrRoomPills();
      const pillCount = pills.length;
      const pillGap = 10;
      const pillW = (972 - pillGap * (pillCount - 1)) / pillCount;
      for (let i = 0; i < pillCount; i += 1) {
        const pill = pills[i];
        const px = 26 + i * (pillW + pillGap);
        this.addButton(
          `tp:${pill.id}`,
          px,
          474,
          pillW,
          58,
          { type: 'teleport-room', presetId: pill.id },
          {
            label: pill.label,
            accent: 'amber',
            fontSize: 18,
          },
        );
      }

      // Row B in VR: Hide Exterior Walls | Opacity - / % / + | Exit VR
      this.addButton(
        'toggle-ext',
        26,
        546,
        322,
        58,
        { type: 'toggle-hide-exterior' },
        {
          label: `Exterior Walls: ${this.state.hideExteriorWalls ? 'Hidden' : 'Shown'}`,
          subLabel: 'Toggle perimeter shell visibility',
          active: this.state.hideExteriorWalls,
          accent: 'cyan',
          fontSize: 17,
        },
      );

      this.addButton(
        'opacity-down',
        360,
        546,
        120,
        58,
        { type: 'adjust-opacity', delta: -0.1 },
        { label: 'Opacity −', accent: 'neutral', fontSize: 16 },
      );

      drawRoundRect(ctx, 490, 546, 130, 58, 10);
      ctx.fillStyle = COLORS.bgPanel;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = COLORS.borderSubtle;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 22px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textPrimary;
      ctx.fillText(`${Math.round(this.state.opacity * 100)}%`, 490 + 65, 568);
      ctx.font = `500 12px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textDim;
      ctx.fillText('OPACITY', 490 + 65, 591);

      this.addButton(
        'opacity-up',
        630,
        546,
        120,
        58,
        { type: 'adjust-opacity', delta: 0.1 },
        { label: 'Opacity +', accent: 'neutral', fontSize: 16 },
      );

      this.addButton(
        'exit-xr-vr',
        762,
        546,
        236,
        58,
        { type: 'exit-xr' },
        {
          label: 'Exit VR Session',
          subLabel: 'Return to desktop stage',
          accent: 'coral',
          fontSize: 17,
        },
      );

      // VR Live Room Telemetry Bar
      drawRoundRect(ctx, 26, 618, 972, 64, 10);
      ctx.fillStyle = COLORS.bgPanel;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = COLORS.borderSubtle;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `600 16px ${FONT_MONO}`;
      ctx.fillStyle = this.state.flashMessage ? COLORS.amber : COLORS.textPrimary;
      const tel = this.state.telemetry;
      const vrStatus = this.state.flashMessage
        ? this.state.flashMessage
        : tel
          ? `${tel.roomName}  ·  ${tel.flooring.toUpperCase()}  ·  ${tel.ceilingLabel}`
          : 'Left Stick Walk  ·  Right Stick Snap-Turn 30°  ·  Trigger Teleport';
      ctx.fillText(truncateText(ctx, vrStatus, 936), 44, 650);
    }

    // =========================================================================
    // FOOTER CONTROLLER LEGEND + EXIT XR
    // =========================================================================
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `500 14px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.textDim;
    const footerLegend = isAr
      ? 'Y Menu  ·  X Flip A↔B  ·  B View  ·  A Lock  ·  R-Stick Rotate  ·  L-Stick Opacity'
      : 'Y Menu  ·  X Flip A↔B  ·  B View  ·  L-Stick Walk  ·  R-Stick 30° Turn  ·  Trig Teleport';
    ctx.fillText(footerLegend, 28, 725);

    if (isAr) {
      this.addButton(
        'exit-xr-ar',
        854,
        702,
        144,
        44,
        { type: 'exit-xr' },
        { label: 'Exit AR', accent: 'coral', fontSize: 16 },
      );
    }

    this.texture.needsUpdate = true;
  }

  private resolveVrRoomPills(): { id: string; label: string }[] {
    const presets = this.state.roomPresets;
    if (!presets || presets.length === 0) {
      return [...DEFAULT_VR_TELEPORT_PILLS];
    }
    const desiredIds = ['stairs', 'kitchen', 'fireplace', 'walkout', 'office', 'master'];
    const matched: { id: string; label: string }[] = [];
    for (const key of desiredIds) {
      const found = presets.find(
        (p) =>
          p.id.toLowerCase().includes(key) || p.label.toLowerCase().includes(key),
      );
      if (found) {
        matched.push({ id: found.id, label: found.label });
      }
    }
    if (matched.length >= 4) {
      return matched.slice(0, 6);
    }
    return presets.slice(0, 6).map((p) => ({ id: p.id, label: p.label }));
  }

  public dispose(): void {
    this.texture.dispose();
    this.slateMesh.geometry.dispose();
    (this.slateMesh.material as THREE.Material).dispose();
    this.backplateMesh.geometry.dispose();
    (this.backplateMesh.material as THREE.Material).dispose();
    this.accentBarMesh.geometry.dispose();
    (this.accentBarMesh.material as THREE.Material).dispose();
  }
}
