import {
  CALIBRATION_PAIR_PRESETS,
  CRITIQUES_BY_ID,
  FEATURED_PLAN_IDS,
  LANDMARKS,
  LANDMARKS_BY_ID,
  SHELL_DATA,
  classifyPlanGroup,
  getLandmarkPairDistance,
} from '../data';
import type {
  CustomImagePlanSpec,
  FlooringBreakdownSqFt,
  FloorPlan,
  LandmarkId,
  PlanCritiqueSummary,
  PlanGroupId,
  RoomTeleportPreset,
  SavedCalibrationState,
  ViewStyleMode,
  WalkTelemetry,
  XrCapabilityStatus,
} from '../types';

export type CameraControlMode = 'orbit' | 'walk';

export type UnifiedPlanItem =
  | {
      kind: 'architectural';
      id: string;
      shortCode: string;
      title: string;
      group: PlanGroupId;
      plan: FloorPlan;
      critique?: PlanCritiqueSummary;
    }
  | {
      kind: 'custom-image';
      id: string;
      shortCode: string;
      title: string;
      group: 'custom';
      spec: CustomImagePlanSpec;
    };

export interface AppShellCallbacks {
  onSelectPlan: (planId: string) => void;
  onPrevPlan: () => void;
  onNextPlan: () => void;
  onFlipAB: () => void;
  onViewStyleChange: (mode: ViewStyleMode) => void;
  onCameraModeChange: (mode: CameraControlMode) => void;
  onEnterAr: () => void;
  onEnterVr: () => void;
  onRoomTeleport: (preset: RoomTeleportPreset) => void;
  onOpenCustomModal: () => void;
  onToggleMinimap: () => void;
  onCalibrationChange: (patch: Partial<SavedCalibrationState>) => void;
  onResetAnchor: () => void;
  onTouchMoveChange: (forward: number, right: number) => void;
}

const CATEGORY_LABELS: Record<string, string> = {
  codeSafety: 'Code & Egress Safety',
  structuralHarmony: 'Structural Harmony',
  acousticIsolation: 'Acoustic Isolation',
  daylightViews: 'Daylight & Views',
  kitchenMep: 'Kitchen & MEP',
  flooringZoning: 'Flooring Zoning',
  circulationPrivacy: 'Circulation & Privacy',
  masterSuiteWet: 'Master Suite & Wet Core',
  officeFlex: 'Office & Flex Space',
  buildability: 'Buildability & Cost',
};

const GROUP_TABS: readonly { id: PlanGroupId; label: string }[] = [
  { id: 'featured', label: 'Featured' },
  { id: 'clean-v0', label: 'Clean-Sheet (c1–c3)' },
  { id: 'ai', label: 'AI Architect (v8–v10)' },
  { id: 'family', label: 'Baseline (v1–v7)' },
  { id: 'shell', label: 'Shell (v0)' },
  { id: 'custom', label: '+ Custom' },
];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractShortCode(plan: FloorPlan): string {
  const idMatch = plan.id.match(/^([cv]\d+b?)(?:-|$)/i);
  if (idMatch) return idMatch[1].toLowerCase();
  if (plan.author === 'custom' || plan.sourceType === 'uploaded-json') return 'JSON';
  return plan.id.slice(0, 4).toUpperCase();
}

export function extractDisplayTitle(plan: FloorPlan): string {
  const stripped = plan.name.replace(/^[cv]\d+b?\s*[—–-]\s*/i, '').trim();
  return stripped || plan.name;
}

export function toArchitecturalItem(plan: FloorPlan): UnifiedPlanItem {
  return {
    kind: 'architectural',
    id: plan.id,
    shortCode: extractShortCode(plan),
    title: extractDisplayTitle(plan),
    group: classifyPlanGroup(plan),
    plan,
    critique: CRITIQUES_BY_ID[plan.id],
  };
}

export function toCustomImageItem(spec: CustomImagePlanSpec): UnifiedPlanItem {
  return {
    kind: 'custom-image',
    id: spec.id,
    shortCode: 'IMG',
    title: spec.name,
    group: 'custom',
    spec,
  };
}

function getScoreTier(score: number): 'top' | 'mid' | 'low' {
  if (score >= 9.0) return 'top';
  if (score >= 7.0) return 'mid';
  return 'low';
}

function formatFeetInchesCeiling(inches: number): string {
  const safe = Math.max(0, inches);
  const ft = Math.floor(safe / 12);
  const rem = Math.round((safe - ft * 12) * 2) / 2;
  const remText = Number.isInteger(rem) ? String(rem) : rem.toFixed(1);
  return `${ft}'-${remText}"`;
}

function formatFlooringLabel(flooring: WalkTelemetry['flooring']): string {
  switch (flooring) {
    case 'carpet':
      return 'Carpet';
    case 'laminate':
      return 'Laminate';
    case 'tile':
      return 'Tile';
    case 'concrete':
      return 'Concrete';
    default:
      return 'Open';
  }
}

function computeFlooringBreakdown(
  plan: FloorPlan,
  critique?: PlanCritiqueSummary,
): FlooringBreakdownSqFt {
  if (critique?.flooringBreakdownSqFt) {
    return critique.flooringBreakdownSqFt;
  }
  const totals: FlooringBreakdownSqFt = {
    carpet: 0,
    laminate: 0,
    tile: 0,
    concrete: 0,
    total: 0,
  };
  for (const room of plan.rooms) {
    const area = Number.isFinite(room.areaSqFt) ? room.areaSqFt : 0;
    if (room.flooring === 'carpet') totals.carpet += area;
    else if (room.flooring === 'laminate') totals.laminate += area;
    else if (room.flooring === 'tile') totals.tile += area;
    else totals.concrete += area;
    totals.total = (totals.total ?? 0) + area;
  }
  return totals;
}

export class AppShell {
  private readonly root: HTMLElement;
  private readonly callbacks: AppShellCallbacks;

  private items: UnifiedPlanItem[] = [];
  private activeGroup: PlanGroupId = 'featured';
  private activePlanId = '';
  private previousPlanId: string | null = null;
  private viewStyle: ViewStyleMode = 'full';
  private cameraMode: CameraControlMode = 'orbit';
  private drawerOpen = false;
  private drawerTab: 'setup' | 'critic' = 'setup';
  private focusMode = false;
  private pointerLocked = false;
  private minimapVisible = true;
  private calibrationState: SavedCalibrationState | null = null;
  private calMapPickSlot: 'A' | 'B' = 'A';
  private calMapHoverId: LandmarkId | null = null;
  private calMapTransform: { scale: number; offsetX: number; offsetY: number } | null = null;
  private calMapCssW = 300;
  private calMapCssH = 186;
  private calMapResizeObserver: ResizeObserver | null = null;
  private roomPresets: RoomTeleportPreset[] = [];
  private xrStatus: XrCapabilityStatus = {
    arSupported: false,
    vrSupported: false,
    activeMode: 'none',
    message: 'Desktop 3D',
  };

  private toastTimer: number | null = null;
  private readonly touchActive = new Set<'forward' | 'backward' | 'left' | 'right'>();
  private readonly isTouchCapable: boolean;

  // Cached DOM references
  private readonly xrStatusEl: HTMLElement;
  private readonly xrStatusLabelEl: HTMLElement;
  private readonly arBtn: HTMLButtonElement;
  private readonly vrBtn: HTMLButtonElement;
  private readonly drawerToggleBtn: HTMLButtonElement;
  private readonly focusBtn: HTMLButtonElement;
  private readonly minimapToggleBtn: HTMLButtonElement;
  private readonly toastEl: HTMLElement;
  private readonly crosshairEl: HTMLElement;
  private readonly walkHintEl: HTMLElement;
  private readonly touchPadEl: HTMLElement;
  private readonly telemetryRoomEl: HTMLElement;
  private readonly telemetryFloorEl: HTMLElement;
  private readonly telemetryClearanceEl: HTMLElement;
  private readonly jumpStripEl: HTMLElement;
  private readonly groupTabsEl: HTMLElement;
  private readonly planStripEl: HTMLElement;
  private readonly flipBtn: HTMLButtonElement;
  private readonly setupPanelEl: HTMLElement;
  private readonly criticPanelEl: HTMLElement;
  private readonly calBadgeEl: HTMLElement;
  private readonly calPresetsEl: HTMLElement;
  private readonly calMapCanvas: HTMLCanvasElement;
  private readonly calMapCtx: CanvasRenderingContext2D | null;
  private readonly calMapCaptionEl: HTMLElement;
  private readonly calMapDistEl: HTMLElement;
  private readonly calPickABtn: HTMLButtonElement;
  private readonly calPickBBtn: HTMLButtonElement;
  private readonly landmarkASelect: HTMLSelectElement;
  private readonly landmarkBSelect: HTMLSelectElement;
  private readonly landmarkBGroup: HTMLElement;
  private readonly landmarkAHintEl: HTMLElement;
  private readonly landmarkBHintEl: HTMLElement;
  private readonly landmarkBDistEl: HTMLElement;
  private readonly calMetricsEl: HTMLElement;
  private readonly lockAnchorBtn: HTMLButtonElement;
  private readonly hideExtToggle: HTMLInputElement;
  private readonly depthToggle: HTMLInputElement;
  private readonly opacityRange: HTMLInputElement;
  private readonly opacityValEl: HTMLElement;

  constructor(container: HTMLElement, callbacks: AppShellCallbacks) {
    this.root = container;
    this.callbacks = callbacks;
    this.isTouchCapable =
      (typeof window !== 'undefined' &&
        (window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0)) ??
      false;

    const landmarkOptionsHtml = LANDMARKS.map(
      (lm) => `<option value="${escapeHtml(lm.id)}">${escapeHtml(lm.label)}</option>`,
    ).join('');

    const presetPillsHtml = CALIBRATION_PAIR_PRESETS.map((preset) => {
      const dist = getLandmarkPairDistance(preset.landmarkA, preset.landmarkB);
      const starPrefix = preset.badge === 'Recommended' ? '★ ' : '';
      return `
        <button
          type="button"
          class="cal-preset-pill"
          data-cal-preset="${escapeHtml(preset.id)}"
          data-landmark-a="${escapeHtml(preset.landmarkA)}"
          data-landmark-b="${escapeHtml(preset.landmarkB)}"
          title="${escapeHtml(preset.summary)}"
          aria-pressed="false"
        >
          <span class="cal-preset-title">${escapeHtml(preset.shortLabel)}</span>
          <span class="cal-preset-meta mono">${starPrefix}${escapeHtml(dist.feetInches)}</span>
        </button>
      `;
    }).join('');

    this.root.innerHTML = `
      <!-- Top Floating Command Bar -->
      <header class="top-bar hud-interactive" aria-label="Primary Controls">
        <div class="top-bar-left">
          <div class="brand-lockup">
            <span class="brand-mark" aria-hidden="true">
              <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square">
                <path d="M2.5 2.5h11v11h-11z" />
                <path d="M2.5 8h5.5V13.5M8 2.5v3" />
              </svg>
            </span>
            <h1 class="brand-title">Spatial Floorplan XR</h1>
          </div>
          <div class="xr-status-pill" data-role="xr-status" data-status="desktop" title="WebXR Headset Status">
            <span class="xr-status-dot" aria-hidden="true"></span>
            <span data-role="xr-status-label">Desktop 3D</span>
          </div>
        </div>

        <div class="top-bar-center">
          <div class="segmented" role="group" aria-label="Visualization Style">
            <button type="button" class="seg-btn is-active" data-view-style="full" aria-pressed="true" title="Full 3D Architectural View (1)">
              <span class="full-label">Full 3D</span>
              <span class="short-label">Full</span>
            </button>
            <button type="button" class="seg-btn" data-view-style="cutaway" aria-pressed="false" title="42-inch Waist-High Cutaway Dollhouse (2)">
              <span class="full-label">42" Cutaway</span>
              <span class="short-label">42"</span>
            </button>
            <button type="button" class="seg-btn" data-view-style="blueprint" aria-pressed="false" title="AR Floor-Tape Blueprint Mode (3)">
              <span class="full-label">Blueprint</span>
              <span class="short-label">Plan</span>
            </button>
            <button type="button" class="seg-btn" data-view-style="xray" data-accent="cyan" aria-pressed="false" title="Structural X-Ray: Poles, Beams, HVAC & NEC (4)">
              <span class="full-label">X-Ray</span>
              <span class="short-label">X-Ray</span>
            </button>
          </div>

          <div class="segmented" role="group" aria-label="Camera Navigation Mode">
            <button type="button" class="seg-btn is-active" data-camera-mode="orbit" aria-pressed="true" title="Dollhouse Orbit Camera (V)">
              <span class="full-label">Orbit</span>
              <span class="short-label">Orbit</span>
            </button>
            <button type="button" class="seg-btn" data-camera-mode="walk" aria-pressed="false" title="5'8&quot; Eye-Level First-Person Walk (V)">
              <span class="full-label">Walk 5'8"</span>
              <span class="short-label">5'8"</span>
            </button>
          </div>
        </div>

        <div class="top-bar-right">
          <button type="button" class="btn btn-ar" data-action="enter-ar" title="Launch Meta Quest 3 Mixed Reality Passthrough">
            <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h9A1.5 1.5 0 0 1 14 5.5v5a1.5 1.5 0 0 1-1.5 1.5H10l-1.3-1.6a.9.9 0 0 0-1.4 0L6 12H3.5A1.5 1.5 0 0 1 2 10.5v-5z" />
            </svg>
            <span class="btn-full-label">Enter AR</span>
            <span class="btn-compact-label">AR</span>
          </button>

          <button type="button" class="btn btn-vr" data-action="enter-vr" title="Launch Full 3D VR Walkthrough">
            <span class="btn-full-label">Enter VR</span>
            <span class="btn-compact-label">VR</span>
          </button>

          <button
            type="button"
            class="btn btn-toggle btn-drawer-toggle"
            data-action="toggle-drawer"
            aria-expanded="false"
            aria-controls="control-drawer"
            aria-label="Toggle AR Setup and Critic Drawer"
            title="AR Setup & Design Critic Drawer"
          >
            <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
              <path d="M2.5 4h11M2.5 8h11M2.5 12h7" />
            </svg>
            <span class="btn-full-label">Drawer</span>
            <span class="btn-compact-label">Setup</span>
          </button>

          <button
            type="button"
            class="btn btn-icon btn-ghost"
            data-action="toggle-focus"
            aria-pressed="false"
            aria-label="Hide HUD for Pure 3D Focus Mode (Backslash)"
            title="Pure Focus Mode (\\)"
          >
            <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2.5 5.5V3a.5.5 0 0 1 .5-.5h2.5M10.5 2.5H13a.5.5 0 0 1 .5.5v2.5M13.5 10.5V13a.5.5 0 0 1-.5.5h-2.5M5.5 13.5H3a.5.5 0 0 1-.5-.5v-2.5" />
            </svg>
          </button>
        </div>
      </header>

      <!-- Focus Mode Exit Pill -->
      <button type="button" class="focus-exit-btn" data-action="exit-focus" aria-label="Exit Focus Mode">
        <span>Exit Focus</span>
        <kbd class="keycap">\\</kbd>
      </button>

      <!-- Non-Blocking Toast Banner -->
      <div class="hud-toast" data-role="toast" role="status" aria-live="polite"></div>

      <!-- 5'8" Walk Mode Reticle, Hint & Touch Pad -->
      <div class="walk-crosshair" data-role="walk-crosshair" aria-hidden="true">
        <span class="walk-crosshair-dot"></span>
      </div>
      <div class="walk-hint" data-role="walk-hint"></div>
      <div class="touch-walk-pad hud-interactive" data-role="touch-pad" aria-label="Touch Walk Pad">
        <button type="button" class="touch-dir-btn" data-dir="forward" aria-label="Walk Forward">▲</button>
        <button type="button" class="touch-dir-btn" data-dir="left" aria-label="Strafe Left">◀</button>
        <span class="touch-dir-center">5'8"</span>
        <button type="button" class="touch-dir-btn" data-dir="right" aria-label="Strafe Right">▶</button>
        <button type="button" class="touch-dir-btn" data-dir="backward" aria-label="Walk Backward">▼</button>
      </div>

      <!-- Collapsible Right Control Drawer (AR Setup · Critic) -->
      <aside id="control-drawer" class="control-drawer hud-interactive" aria-label="XR Setup and Critic Inspector" aria-hidden="true">
        <div class="drawer-header">
          <div class="drawer-tabs" role="tablist" aria-label="Inspector Tabs">
            <button type="button" class="drawer-tab is-active" role="tab" aria-selected="true" data-drawer-tab="setup">
              AR &amp; VR Setup
            </button>
            <button type="button" class="drawer-tab" role="tab" aria-selected="false" data-drawer-tab="critic">
              Design Verdict
            </button>
          </div>
          <button type="button" class="btn btn-icon btn-ghost" data-action="close-drawer" aria-label="Close Drawer">
            <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        <div class="drawer-body">
          <!-- Tab 1: Quest 3 AR & VR Setup -->
          <section class="drawer-panel" data-panel="setup" aria-labelledby="setup-heading">
            <div class="drawer-section">
              <div class="drawer-section-head">
                <h2 id="setup-heading" class="drawer-heading">Landmark Calibration</h2>
                <span class="cal-badge" data-role="cal-badge" data-state="ready">Point &amp; Snap</span>
              </div>

              <div class="segmented" style="width: 100%;" role="group" aria-label="Calibration Mode">
                <button type="button" class="seg-btn is-active" style="flex: 1;" data-cal-mode="two-point" aria-pressed="true">
                  2-Point Snap
                </button>
                <button type="button" class="seg-btn" style="flex: 1;" data-cal-mode="one-point" aria-pressed="false">
                  1-Point Quick
                </button>
              </div>

              <div class="cal-presets-grid" data-role="cal-presets" role="group" aria-label="Quick Landmark Pair Presets">
                ${presetPillsHtml}
              </div>

              <div class="cal-map-card" aria-label="Interactive Basement Landmark Map">
                <div class="cal-map-toolbar">
                  <div class="cal-pick-group" role="group" aria-label="Map Dot Selection Target">
                    <button type="button" class="cal-pick-btn is-active" data-cal-pick="A" data-slot="A" aria-pressed="true">
                      <span class="step-dot is-amber" aria-hidden="true"></span>
                      <span>Pick ①</span>
                    </button>
                    <button type="button" class="cal-pick-btn" data-cal-pick="B" data-slot="B" aria-pressed="false">
                      <span class="step-dot is-cyan" aria-hidden="true"></span>
                      <span>Pick ②</span>
                    </button>
                  </div>
                  <span class="cal-map-dist mono" data-role="cal-map-dist">16'-4" apart</span>
                </div>
                <div class="cal-map-canvas-wrap">
                  <canvas
                    class="cal-map-canvas"
                    data-role="cal-map-canvas"
                    aria-label="Basement floorplan landmarks — tap any dot to assign Anchor 1 or Anchor 2"
                  ></canvas>
                </div>
                <div class="cal-map-caption" data-role="cal-map-caption">
                  Tap a dot on the map or choose a preset pair
                </div>
              </div>

              <div class="field-group">
                <label class="field-label" for="landmark-a-select">
                  <span class="step-label">
                    <span class="step-dot is-amber" aria-hidden="true"></span>
                    <span>① First Floor Click</span>
                  </span>
                </label>
                <select id="landmark-a-select" class="select-input" data-role="landmark-a">
                  ${landmarkOptionsHtml}
                </select>
                <div class="landmark-spot-hint is-amber" data-role="landmark-a-hint"></div>
              </div>

              <div class="field-group" data-role="landmark-b-group">
                <label class="field-label" for="landmark-b-select">
                  <span class="step-label">
                    <span class="step-dot is-cyan" aria-hidden="true"></span>
                    <span>② Second Floor Click (Locks Direction)</span>
                  </span>
                  <span class="mono step-dist-badge" data-role="landmark-b-dist">16'-4" from ①</span>
                </label>
                <select id="landmark-b-select" class="select-input" data-role="landmark-b">
                  ${landmarkOptionsHtml}
                </select>
                <div class="landmark-spot-hint is-cyan" data-role="landmark-b-hint"></div>
              </div>

              <div class="cal-metrics" data-role="cal-metrics"></div>

              <div class="button-row">
                <button type="button" class="btn btn-toggle" data-action="toggle-lock">Lock Anchor</button>
                <button type="button" class="btn btn-danger" data-action="reset-anchor">Reset Anchor</button>
              </div>
            </div>

            <div class="drawer-section">
              <h3 class="drawer-subhead">AR Passthrough Display</h3>

              <label class="toggle-row">
                <span class="toggle-copy">
                  <span class="toggle-title">Hide Exterior Walls in AR</span>
                  <span class="toggle-desc">Keep real windows, walkout glass &amp; fireplace visible through passthrough</span>
                </span>
                <span class="switch">
                  <input type="checkbox" data-role="hide-ext-toggle" checked />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </span>
              </label>

              <label class="toggle-row">
                <span class="toggle-copy">
                  <span class="toggle-title">Quest 3 Depth Occlusion</span>
                  <span class="toggle-desc">Experimental: lets real walls &amp; columns occlude virtual surfaces</span>
                </span>
                <span class="switch">
                  <input type="checkbox" data-role="depth-toggle" />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </span>
              </label>

              <div class="range-row">
                <div class="field-label">
                  <span>AR Opacity</span>
                  <span class="mono" data-role="opacity-val">92%</span>
                </div>
                <input
                  type="range"
                  class="range-input"
                  data-role="opacity-range"
                  min="0.15"
                  max="1"
                  step="0.01"
                  value="0.92"
                />
              </div>
            </div>

            <div class="drawer-section">
              <h3 class="drawer-subhead">Quest 3 In-Headset Controls</h3>
              <div class="quest-ref-grid">
                <div class="quest-ref-row"><kbd>Y Button</kbd><span>Toggle Floating Spatial Menu</span></div>
                <div class="quest-ref-row"><kbd>X Button</kbd><span>Instant A↔B Flip Design</span></div>
                <div class="quest-ref-row"><kbd>B Button</kbd><span>Cycle Full / 42" / Blueprint / X-Ray</span></div>
                <div class="quest-ref-row"><kbd>A Button</kbd><span>Lock / Unlock Floor Anchor</span></div>
                <div class="quest-ref-row"><kbd>R Trigger</kbd><span>Place Landmark / VR Teleport / UI</span></div>
                <div class="quest-ref-row"><kbd>L / R Stick</kbd><span>Walk &amp; Opacity / 30° Turn &amp; Nudge</span></div>
              </div>
            </div>
          </section>

          <!-- Tab 2: Impartial Design Verdict -->
          <section class="drawer-panel" data-panel="critic" hidden aria-labelledby="critic-heading"></section>
        </div>

        <div class="drawer-footer">
          <button type="button" class="btn btn-toggle is-active" data-action="toggle-minimap" title="Toggle 2D Minimap Radar (M)">
            2D Radar
          </button>
          <button type="button" class="btn" data-action="open-custom">
            + Custom JSON / Image
          </button>
        </div>
      </aside>

      <!-- Bottom Stack: Telemetry + Quick-Jump + Design Switch Dock -->
      <section class="bottom-stack" aria-label="Location Telemetry and Plan Switcher">
        <div class="telemetry-bar">
          <div class="telemetry-chip hud-interactive" aria-label="Current Location and Ceiling Clearance">
            <span class="telemetry-room" data-role="telemetry-room">Loading architectural stage…</span>
            <span class="telemetry-sep" aria-hidden="true">·</span>
            <span class="telemetry-meta">
              <span data-role="telemetry-floor">Laminate</span>
              <span class="telemetry-sep" aria-hidden="true">·</span>
              <span class="telemetry-clearance" data-role="telemetry-clearance">8'-9.5" GenieClip</span>
            </span>
          </div>
          <nav class="room-jump-strip hud-interactive" data-role="room-jumps" aria-label="Room Quick-Jump Teleport"></nav>
        </div>

        <div class="plan-dock hud-interactive" aria-label="Floorplan Design Switcher">
          <div class="dock-header">
            <div class="group-tabs" data-role="group-tabs" role="tablist" aria-label="Design Collections"></div>
            <div class="dock-transport">
              <button type="button" class="transport-btn" data-action="prev-plan" aria-label="Previous Plan ([)" title="Previous Plan ([)">
                <span>← Prev</span>
              </button>
              <button type="button" class="transport-btn transport-flip" data-action="flip-ab" aria-label="Instant A/B Flip between last two plans (Tab)" title="Instant A↔B Flip (Tab)">
                <span>A↔B Flip</span>
                <kbd class="keycap">Tab</kbd>
              </button>
              <button type="button" class="transport-btn" data-action="next-plan" aria-label="Next Plan (])" title="Next Plan (])">
                <span>Next →</span>
              </button>
            </div>
          </div>
          <div class="plan-strip" data-role="plan-strip" role="listbox" aria-label="Floorplan Cards"></div>
        </div>
      </section>
    `;

    this.xrStatusEl = this.query('[data-role="xr-status"]');
    this.xrStatusLabelEl = this.query('[data-role="xr-status-label"]');
    this.arBtn = this.query('[data-action="enter-ar"]');
    this.vrBtn = this.query('[data-action="enter-vr"]');
    this.drawerToggleBtn = this.query('[data-action="toggle-drawer"]');
    this.focusBtn = this.query('[data-action="toggle-focus"]');
    this.minimapToggleBtn = this.query('[data-action="toggle-minimap"]');
    this.toastEl = this.query('[data-role="toast"]');
    this.crosshairEl = this.query('[data-role="walk-crosshair"]');
    this.walkHintEl = this.query('[data-role="walk-hint"]');
    this.touchPadEl = this.query('[data-role="touch-pad"]');
    this.telemetryRoomEl = this.query('[data-role="telemetry-room"]');
    this.telemetryFloorEl = this.query('[data-role="telemetry-floor"]');
    this.telemetryClearanceEl = this.query('[data-role="telemetry-clearance"]');
    this.jumpStripEl = this.query('[data-role="room-jumps"]');
    this.groupTabsEl = this.query('[data-role="group-tabs"]');
    this.planStripEl = this.query('[data-role="plan-strip"]');
    this.flipBtn = this.query('[data-action="flip-ab"]');
    this.setupPanelEl = this.query('[data-panel="setup"]');
    this.criticPanelEl = this.query('[data-panel="critic"]');
    this.calBadgeEl = this.query('[data-role="cal-badge"]');
    this.calPresetsEl = this.query('[data-role="cal-presets"]');
    this.calMapCanvas = this.query<HTMLCanvasElement>('[data-role="cal-map-canvas"]');
    this.calMapCtx = this.calMapCanvas.getContext('2d');
    this.calMapCaptionEl = this.query('[data-role="cal-map-caption"]');
    this.calMapDistEl = this.query('[data-role="cal-map-dist"]');
    this.calPickABtn = this.query<HTMLButtonElement>('[data-cal-pick="A"]');
    this.calPickBBtn = this.query<HTMLButtonElement>('[data-cal-pick="B"]');
    this.landmarkASelect = this.query('[data-role="landmark-a"]');
    this.landmarkBSelect = this.query('[data-role="landmark-b"]');
    this.landmarkBGroup = this.query('[data-role="landmark-b-group"]');
    this.landmarkAHintEl = this.query('[data-role="landmark-a-hint"]');
    this.landmarkBHintEl = this.query('[data-role="landmark-b-hint"]');
    this.landmarkBDistEl = this.query('[data-role="landmark-b-dist"]');
    this.calMetricsEl = this.query('[data-role="cal-metrics"]');
    this.lockAnchorBtn = this.query('[data-action="toggle-lock"]');
    this.hideExtToggle = this.query('[data-role="hide-ext-toggle"]');
    this.depthToggle = this.query('[data-role="depth-toggle"]');
    this.opacityRange = this.query('[data-role="opacity-range"]');
    this.opacityValEl = this.query('[data-role="opacity-val"]');

    this.bindEvents();
    this.updateWalkOverlays();
  }

  private query<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`AppShell missing required element: ${selector}`);
    }
    return el;
  }

  private bindEvents(): void {
    // View Style segmented buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-view-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.viewStyle as ViewStyleMode;
        if (mode) this.callbacks.onViewStyleChange(mode);
      });
    });

    // Camera Mode segmented buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-camera-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.cameraMode as CameraControlMode;
        if (mode) this.callbacks.onCameraModeChange(mode);
      });
    });

    // Primary XR CTAs
    this.arBtn.addEventListener('click', () => this.callbacks.onEnterAr());
    this.vrBtn.addEventListener('click', () => this.callbacks.onEnterVr());

    // Drawer & Focus
    this.drawerToggleBtn.addEventListener('click', () => this.setDrawerOpen(!this.drawerOpen));
    this.query('[data-action="close-drawer"]').addEventListener('click', () =>
      this.setDrawerOpen(false),
    );
    this.focusBtn.addEventListener('click', () => this.setFocusMode(!this.focusMode));
    this.query('[data-action="exit-focus"]').addEventListener('click', () =>
      this.setFocusMode(false),
    );

    // Drawer Tabs
    this.root.querySelectorAll<HTMLButtonElement>('[data-drawer-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const tab = tabBtn.dataset.drawerTab as 'setup' | 'critic';
        this.setDrawerTab(tab);
      });
    });

    // Drawer Footer
    this.minimapToggleBtn.addEventListener('click', () => this.callbacks.onToggleMinimap());
    this.query('[data-action="open-custom"]').addEventListener('click', () =>
      this.callbacks.onOpenCustomModal(),
    );

    // Dock Transport
    this.query('[data-action="prev-plan"]').addEventListener('click', () =>
      this.callbacks.onPrevPlan(),
    );
    this.query('[data-action="next-plan"]').addEventListener('click', () =>
      this.callbacks.onNextPlan(),
    );
    this.flipBtn.addEventListener('click', () => this.callbacks.onFlipAB());

    // Calibration Mode
    this.root.querySelectorAll<HTMLButtonElement>('[data-cal-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.calMode as 'two-point' | 'one-point';
        if (mode === 'one-point') {
          this.setCalMapPickSlot('A');
        }
        this.callbacks.onCalibrationChange({ mode });
      });
    });

    // Quick Pair Preset Pills
    this.calPresetsEl.querySelectorAll<HTMLButtonElement>('[data-cal-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const landmarkA = btn.dataset.landmarkA as LandmarkId | undefined;
        const landmarkB = btn.dataset.landmarkB as LandmarkId | undefined;
        if (landmarkA && landmarkB) {
          this.callbacks.onCalibrationChange({
            mode: 'two-point',
            landmarkA,
            landmarkB,
          });
        }
      });
    });

    // Interactive Calibration Map Target Slot Toggle (Pick ① / Pick ②)
    this.calPickABtn.addEventListener('click', () => this.setCalMapPickSlot('A'));
    this.calPickBBtn.addEventListener('click', () => this.setCalMapPickSlot('B'));

    // Interactive Calibration Mini-Map Pointer Interaction
    this.calMapCanvas.addEventListener('pointermove', (ev) => {
      const hit = this.findCalMapLandmarkAtClient(ev.clientX, ev.clientY);
      if (hit !== this.calMapHoverId) {
        this.calMapHoverId = hit;
        this.calMapCanvas.classList.toggle('is-hover-dot', hit !== null);
        this.updateCalMapCaption();
        this.renderCalibrationMiniMap();
      }
    });

    this.calMapCanvas.addEventListener('pointerleave', () => {
      if (this.calMapHoverId !== null) {
        this.calMapHoverId = null;
        this.calMapCanvas.classList.remove('is-hover-dot');
        this.updateCalMapCaption();
        this.renderCalibrationMiniMap();
      }
    });

    this.calMapCanvas.addEventListener('click', (ev) => {
      const hitId = this.findCalMapLandmarkAtClient(ev.clientX, ev.clientY);
      if (!hitId || !this.calibrationState) return;

      const isTwoPoint = this.calibrationState.mode === 'two-point';
      if (!isTwoPoint || this.calMapPickSlot === 'A') {
        const patch: Partial<SavedCalibrationState> = { landmarkA: hitId };
        if (isTwoPoint && hitId === this.calibrationState.landmarkB) {
          patch.landmarkB = this.calibrationState.landmarkA;
        }
        this.callbacks.onCalibrationChange(patch);
        if (isTwoPoint) {
          this.setCalMapPickSlot('B');
        }
      } else {
        const patch: Partial<SavedCalibrationState> = { landmarkB: hitId };
        if (hitId === this.calibrationState.landmarkA) {
          patch.landmarkA = this.calibrationState.landmarkB;
        }
        this.callbacks.onCalibrationChange(patch);
        this.setCalMapPickSlot('A');
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.calMapResizeObserver = new ResizeObserver(() => {
        this.syncCalibrationMapSize();
        this.renderCalibrationMiniMap();
      });
      this.calMapResizeObserver.observe(this.calMapCanvas);
    }

    this.landmarkASelect.addEventListener('change', () => {
      const nextA = this.landmarkASelect.value as LandmarkId;
      const patch: Partial<SavedCalibrationState> = { landmarkA: nextA };
      if (this.calibrationState && nextA === this.calibrationState.landmarkB) {
        patch.landmarkB = nextA === 'fireplace_center' ? 'walkout_door' : 'fireplace_center';
      }
      this.callbacks.onCalibrationChange(patch);
    });

    this.landmarkBSelect.addEventListener('change', () => {
      const nextB = this.landmarkBSelect.value as LandmarkId;
      const patch: Partial<SavedCalibrationState> = { landmarkB: nextB };
      if (this.calibrationState && nextB === this.calibrationState.landmarkA) {
        patch.landmarkA = nextB === 'walkout_door' ? 'fireplace_center' : 'walkout_door';
      }
      this.callbacks.onCalibrationChange(patch);
    });

    this.lockAnchorBtn.addEventListener('click', () => {
      const nextLocked = !(this.calibrationState?.locked ?? false);
      this.callbacks.onCalibrationChange({ locked: nextLocked });
    });

    this.query('[data-action="reset-anchor"]').addEventListener('click', () => {
      this.callbacks.onResetAnchor();
    });

    this.hideExtToggle.addEventListener('change', () => {
      this.callbacks.onCalibrationChange({
        hideExteriorWallsInAr: this.hideExtToggle.checked,
      });
    });

    this.depthToggle.addEventListener('change', () => {
      this.callbacks.onCalibrationChange({
        depthOcclusion: this.depthToggle.checked,
      });
    });

    this.opacityRange.addEventListener('input', () => {
      const opacity = parseFloat(this.opacityRange.value);
      if (Number.isFinite(opacity)) {
        this.opacityValEl.textContent = `${Math.round(opacity * 100)}%`;
        this.callbacks.onCalibrationChange({ opacity });
      }
    });

    // Touch Walk Pad (coarse pointer / mobile / tablet)
    const syncTouchVector = () => {
      const forward =
        (this.touchActive.has('forward') ? 1 : 0) - (this.touchActive.has('backward') ? 1 : 0);
      const right =
        (this.touchActive.has('right') ? 1 : 0) - (this.touchActive.has('left') ? 1 : 0);
      this.callbacks.onTouchMoveChange(forward, right);
    };

    this.touchPadEl.querySelectorAll<HTMLButtonElement>('[data-dir]').forEach((btn) => {
      const dir = btn.dataset.dir as 'forward' | 'backward' | 'left' | 'right';
      const press = (ev: PointerEvent) => {
        ev.preventDefault();
        btn.setPointerCapture?.(ev.pointerId);
        this.touchActive.add(dir);
        btn.classList.add('is-pressed');
        syncTouchVector();
      };
      const release = () => {
        if (!this.touchActive.has(dir)) return;
        this.touchActive.delete(dir);
        btn.classList.remove('is-pressed');
        syncTouchVector();
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    });
  }

  public setPlans(
    items: UnifiedPlanItem[],
    activePlanId: string,
    previousPlanId: string | null,
  ): void {
    this.items = items;
    this.activePlanId = activePlanId;
    this.previousPlanId = previousPlanId;
    this.renderGroupTabs();
    this.renderPlanStrip();
    this.renderCriticPanel();
    this.updateFlipButton();
  }

  public setActiveGroup(group: PlanGroupId): void {
    this.activeGroup = group;
    this.renderGroupTabs();
    this.renderPlanStrip();
  }

  public getFilteredPlans(): UnifiedPlanItem[] {
    if (this.activeGroup === 'featured') {
      const byId = new Map(this.items.map((item) => [item.id, item]));
      const featured: UnifiedPlanItem[] = [];
      for (const id of FEATURED_PLAN_IDS) {
        const hit = byId.get(id);
        if (hit) featured.push(hit);
      }
      // Include custom uploads at the front of Featured only if user specifically switches to Custom;
      // Featured stays clean & curated.
      return featured.length > 0 ? featured : this.items;
    }
    return this.items.filter((item) => item.group === this.activeGroup);
  }

  public setViewStyle(mode: ViewStyleMode): void {
    this.viewStyle = mode;
    this.root.querySelectorAll<HTMLButtonElement>('[data-view-style]').forEach((btn) => {
      const active = btn.dataset.viewStyle === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  public setCameraMode(mode: CameraControlMode): void {
    this.cameraMode = mode;
    this.root.querySelectorAll<HTMLButtonElement>('[data-camera-mode]').forEach((btn) => {
      const active = btn.dataset.cameraMode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (mode !== 'walk' && this.touchActive.size > 0) {
      this.touchActive.clear();
      this.callbacks.onTouchMoveChange(0, 0);
    }
    this.updateWalkOverlays();
  }

  public setPointerLocked(locked: boolean): void {
    this.pointerLocked = locked;
    this.updateWalkOverlays();
  }

  public setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
    this.root.classList.toggle('is-drawer-open', open);
    this.drawerToggleBtn.classList.toggle('is-active', open);
    this.drawerToggleBtn.setAttribute('aria-expanded', String(open));
    this.query('#control-drawer').setAttribute('aria-hidden', String(!open));
    if (open && this.drawerTab === 'setup') {
      requestAnimationFrame(() => {
        this.syncCalibrationMapSize();
        this.renderCalibrationMiniMap();
      });
    }
  }

  public setDrawerTab(tab: 'setup' | 'critic'): void {
    this.drawerTab = tab;
    this.root.querySelectorAll<HTMLButtonElement>('[data-drawer-tab]').forEach((btn) => {
      const active = btn.dataset.drawerTab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    this.setupPanelEl.hidden = tab !== 'setup';
    this.criticPanelEl.hidden = tab !== 'critic';
    if (tab === 'setup') {
      requestAnimationFrame(() => {
        this.syncCalibrationMapSize();
        this.renderCalibrationMiniMap();
      });
    }
  }

  public setFocusMode(enabled: boolean): void {
    this.focusMode = enabled;
    this.root.classList.toggle('is-focus-mode', enabled);
    this.focusBtn.setAttribute('aria-pressed', String(enabled));
    this.updateWalkOverlays();
  }

  public getFocusMode(): boolean {
    return this.focusMode;
  }

  public setMinimapVisible(visible: boolean): void {
    this.minimapVisible = visible;
    this.minimapToggleBtn.classList.toggle('is-active', visible);
    this.minimapToggleBtn.setAttribute('aria-pressed', String(visible));
  }

  public setXrCapabilityStatus(status: XrCapabilityStatus): void {
    this.xrStatus = status;

    if (status.activeMode === 'ar') {
      this.xrStatusEl.dataset.status = 'active';
      this.xrStatusLabelEl.textContent = 'AR Live';
    } else if (status.activeMode === 'vr') {
      this.xrStatusEl.dataset.status = 'active';
      this.xrStatusLabelEl.textContent = 'VR Live';
    } else if (status.arSupported) {
      this.xrStatusEl.dataset.status = 'ar-ready';
      this.xrStatusLabelEl.textContent = 'Quest MR Ready';
    } else if (status.vrSupported) {
      this.xrStatusEl.dataset.status = 'vr-ready';
      this.xrStatusLabelEl.textContent = 'VR Ready';
    } else {
      this.xrStatusEl.dataset.status = 'desktop';
      this.xrStatusLabelEl.textContent = 'Desktop 3D';
    }

    const arLive = status.activeMode === 'ar';
    this.arBtn.classList.toggle('is-live', arLive);
    this.arBtn.querySelector('.btn-full-label')!.textContent = arLive ? 'Exit AR' : 'Enter AR';
    this.arBtn.querySelector('.btn-compact-label')!.textContent = arLive ? 'Exit AR' : 'AR';

    const vrLive = status.activeMode === 'vr';
    this.vrBtn.classList.toggle('is-live', vrLive);
    this.vrBtn.querySelector('.btn-full-label')!.textContent = vrLive ? 'Exit VR' : 'Enter VR';
    this.vrBtn.querySelector('.btn-compact-label')!.textContent = vrLive ? 'Exit VR' : 'VR';
    this.updateWalkOverlays();
  }

  public setCalibrationState(state: SavedCalibrationState): void {
    this.calibrationState = state;

    this.root.querySelectorAll<HTMLButtonElement>('[data-cal-mode]').forEach((btn) => {
      const active = btn.dataset.calMode === state.mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    this.landmarkASelect.value = state.landmarkA;
    this.landmarkBSelect.value = state.landmarkB;
    const isOnePoint = state.mode === 'one-point';
    this.landmarkBGroup.hidden = isOnePoint;
    this.calPresetsEl.hidden = isOnePoint;
    this.calPickBBtn.hidden = isOnePoint;
    if (isOnePoint && this.calMapPickSlot !== 'A') {
      this.setCalMapPickSlot('A');
    }

    // Highlight active Quick Pair preset card
    this.calPresetsEl.querySelectorAll<HTMLButtonElement>('[data-cal-preset]').forEach((btn) => {
      const active =
        !isOnePoint &&
        btn.dataset.landmarkA === state.landmarkA &&
        btn.dataset.landmarkB === state.landmarkB;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    // Update plain-English Step ① & Step ② guidance cards + pair distance badges
    const lmA = LANDMARKS_BY_ID[state.landmarkA] ?? LANDMARKS[0];
    const lmB = LANDMARKS_BY_ID[state.landmarkB] ?? LANDMARKS[1];
    const pairDist = getLandmarkPairDistance(state.landmarkA, state.landmarkB);
    this.landmarkBDistEl.textContent = `${pairDist.feetInches} from ①`;
    this.calMapDistEl.textContent = isOnePoint ? '1-Point Anchor' : `${pairDist.feetInches} apart`;

    this.landmarkAHintEl.innerHTML = `
      <div class="landmark-spot-row">
        <span class="landmark-spot-k">Where</span>
        <span>${escapeHtml(lmA.whereInRoom)}</span>
      </div>
      <div class="landmark-spot-row">
        <span class="landmark-spot-k">Floor spot</span>
        <span>${escapeHtml(lmA.exactSpot)}</span>
      </div>
    `;

    this.landmarkBHintEl.innerHTML = `
      <div class="landmark-spot-row">
        <span class="landmark-spot-k">Where</span>
        <span>${escapeHtml(lmB.whereInRoom)}</span>
      </div>
      <div class="landmark-spot-row">
        <span class="landmark-spot-k">Floor spot</span>
        <span>${escapeHtml(lmB.exactSpot)}</span>
      </div>
    `;

    this.updateCalMapCaption();
    this.syncCalibrationMapSize();
    this.renderCalibrationMiniMap();

    this.hideExtToggle.checked = state.hideExteriorWallsInAr;
    this.depthToggle.checked = state.depthOcclusion;
    this.opacityRange.value = state.opacity.toFixed(2);
    this.opacityValEl.textContent = `${Math.round(state.opacity * 100)}%`;

    if (state.pose && state.locked) {
      this.calBadgeEl.dataset.state = 'locked';
      this.calBadgeEl.textContent = 'Locked & Saved';
    } else if (state.pose) {
      this.calBadgeEl.dataset.state = 'calibrated';
      this.calBadgeEl.textContent = 'Calibrated & Saved';
    } else {
      this.calBadgeEl.dataset.state = 'ready';
      this.calBadgeEl.textContent = 'Ready to Point & Snap';
    }

    this.lockAnchorBtn.classList.toggle('is-active', state.locked);
    this.lockAnchorBtn.textContent = state.locked ? 'Unlock Anchor' : 'Lock Anchor';

    if (state.pose) {
      const deg = (((state.pose.rotationY * 180) / Math.PI) % 360 + 360) % 360;
      const errMm = Math.round(state.pose.errorMeters * 1000);
      this.calMetricsEl.innerHTML = `
        <div class="metric-tile">
          <span class="metric-tile-label">Fit Residual</span>
          <span class="metric-tile-val">±${errMm} mm</span>
        </div>
        <div class="metric-tile">
          <span class="metric-tile-label">Heading · Scale</span>
          <span class="metric-tile-val">${deg.toFixed(1)}° · ${state.pose.scale.toFixed(3)}×</span>
        </div>
      `;
    } else {
      this.calMetricsEl.innerHTML = `
        <div class="metric-tile">
          <span class="metric-tile-label">Anchor Scale</span>
          <span class="metric-tile-val">1.000× True 1:1</span>
        </div>
        <div class="metric-tile">
          <span class="metric-tile-label">Plan Switch</span>
          <span class="metric-tile-val">Preserves Anchor</span>
        </div>
      `;
    }
  }

  public setRoomPresets(presets: RoomTeleportPreset[]): void {
    this.roomPresets = presets;
    this.jumpStripEl.innerHTML = '';
    for (const preset of presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jump-pill';
      btn.textContent = preset.label;
      btn.title = `Jump to ${preset.label}`;
      btn.addEventListener('click', () => this.callbacks.onRoomTeleport(preset));
      this.jumpStripEl.appendChild(btn);
    }
  }

  public setTelemetry(telemetry: WalkTelemetry): void {
    this.telemetryRoomEl.textContent = telemetry.roomName;
    this.telemetryFloorEl.textContent = formatFlooringLabel(telemetry.flooring);
    const hasHeight = /['’]/.test(telemetry.ceilingLabel);
    this.telemetryClearanceEl.textContent = hasHeight
      ? telemetry.ceilingLabel
      : `${formatFeetInchesCeiling(telemetry.ceilingHeightIn)} ${telemetry.ceilingLabel}`;
    this.telemetryClearanceEl.classList.toggle('is-low', telemetry.ceilingHeightIn < 96);
  }

  public showToast(
    message: string,
    tone: 'amber' | 'cyan' | 'emerald' | 'coral' = 'amber',
    durationMs = 2400,
  ): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastEl.dataset.tone = tone;
    this.toastEl.textContent = message;
    this.toastEl.classList.add('is-visible');
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
      this.toastTimer = null;
    }, durationMs);
  }

  private updateWalkOverlays(): void {
    const inWalk = this.cameraMode === 'walk' && this.xrStatus.activeMode === 'none';
    this.crosshairEl.classList.toggle('is-visible', inWalk && this.pointerLocked);
    this.walkHintEl.classList.toggle('is-visible', inWalk && !this.focusMode);
    this.touchPadEl.classList.toggle('is-visible', inWalk && this.isTouchCapable && !this.focusMode);

    if (inWalk) {
      if (this.isTouchCapable) {
        this.walkHintEl.innerHTML =
          '<strong>5\'8" Walk</strong> · Drag screen to look · Pad to walk · Tap map to jump';
      } else if (this.pointerLocked) {
        this.walkHintEl.innerHTML =
          '<strong>5\'8" Walk</strong> · WASD Move · Shift Run · C Crouch · Tab Flip Plan · Esc Unlock';
      } else {
        this.walkHintEl.innerHTML =
          '<strong>Click viewport to look</strong> · WASD Walk · Shift Run · Tab Flip Plan · Esc Unlock';
      }
    }
  }

  private updateFlipButton(): void {
    const prev = this.items.find((i) => i.id === this.previousPlanId);
    if (prev) {
      this.flipBtn.title = `Instant A↔B Flip to ${prev.shortCode.toUpperCase()} (${prev.title}) [Tab]`;
    } else {
      this.flipBtn.title = 'Instant A↔B Flip between last two viewed designs [Tab]';
    }
  }

  private renderGroupTabs(): void {
    const countByGroup = new Map<PlanGroupId, number>();
    for (const item of this.items) {
      countByGroup.set(item.group, (countByGroup.get(item.group) ?? 0) + 1);
    }
    const featuredCount = FEATURED_PLAN_IDS.filter((id) =>
      this.items.some((item) => item.id === id),
    ).length;
    countByGroup.set('featured', featuredCount);

    this.groupTabsEl.innerHTML = '';
    for (const tab of GROUP_TABS) {
      const count = countByGroup.get(tab.id) ?? 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'tab';
      btn.className = 'group-tab';
      if (tab.id === 'custom') btn.classList.add('group-tab-custom');
      const isActive = this.activeGroup === tab.id;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', String(isActive));

      const countMarkup =
        tab.id === 'custom' && count === 0
          ? ''
          : `<span class="group-tab-count">${count}</span>`;
      btn.innerHTML = `<span>${escapeHtml(tab.label)}</span>${countMarkup}`;

      btn.addEventListener('click', () => {
        if (tab.id === 'custom' && count === 0) {
          this.setActiveGroup('custom');
          this.callbacks.onOpenCustomModal();
        } else if (tab.id === 'custom' && this.activeGroup === 'custom') {
          this.callbacks.onOpenCustomModal();
        } else {
          this.setActiveGroup(tab.id);
        }
      });

      this.groupTabsEl.appendChild(btn);
    }
  }

  private renderPlanStrip(): void {
    const list = this.getFilteredPlans();
    this.planStripEl.innerHTML = '';

    if (this.activeGroup === 'custom' && list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'plan-empty-custom';
      empty.innerHTML = `
        <span>Load a Studio <strong>.json</strong> FloorPlan or any <strong>2D PNG/JPG/WebP/SVG</strong> image for instant 3D &amp; Quest AR.</span>
      `;
      const uploadBtn = document.createElement('button');
      uploadBtn.type = 'button';
      uploadBtn.className = 'btn btn-ar';
      uploadBtn.textContent = '+ Upload Plan';
      uploadBtn.addEventListener('click', () => this.callbacks.onOpenCustomModal());
      empty.appendChild(uploadBtn);
      this.planStripEl.appendChild(empty);
      return;
    }

    if (this.activeGroup === 'custom') {
      const addCard = document.createElement('button');
      addCard.type = 'button';
      addCard.className = 'plan-card';
      addCard.style.flex = '0 0 148px';
      addCard.style.borderStyle = 'dashed';
      addCard.style.borderColor = 'var(--cyan-border)';
      addCard.innerHTML = `
        <div class="plan-card-top">
          <span class="plan-code" style="color: var(--cyan);">+ NEW</span>
          <span class="plan-score-pill" data-tier="custom">UPLOAD</span>
        </div>
        <span class="plan-name">Add JSON / Image</span>
      `;
      addCard.addEventListener('click', () => this.callbacks.onOpenCustomModal());
      this.planStripEl.appendChild(addCard);
    }

    let activeCardEl: HTMLButtonElement | null = null;

    for (const item of list) {
      const isActive = item.id === this.activePlanId;
      const isPrevAB = item.id === this.previousPlanId && !isActive;

      const card = document.createElement('button');
      card.type = 'button';
      card.role = 'option';
      card.className = 'plan-card';
      card.classList.toggle('is-active', isActive);
      card.classList.toggle('is-prev-ab', isPrevAB);
      card.setAttribute('aria-selected', String(isActive));

      let badgeHtml = `<span class="plan-score-pill" data-tier="custom">CUSTOM</span>`;
      if (item.kind === 'architectural' && item.critique) {
        const tier = getScoreTier(item.critique.overallScore);
        badgeHtml = `<span class="plan-score-pill" data-tier="${tier}">${item.critique.overallScore.toFixed(2)} ${escapeHtml(item.critique.grade)}</span>`;
      } else if (item.kind === 'custom-image') {
        badgeHtml = `<span class="plan-score-pill" data-tier="custom">${item.spec.realWidthMeters.toFixed(1)}m 2D</span>`;
      }

      const abTag = isPrevAB ? '<span class="plan-ab-tag" title="Previous A/B Flip target">B</span>' : '';

      card.innerHTML = `
        <div class="plan-card-top">
          <span class="plan-code-wrap">
            <span class="plan-group-dot" data-group="${escapeHtml(item.group)}" aria-hidden="true"></span>
            <span class="plan-code">${escapeHtml(item.shortCode)}</span>
            ${abTag}
          </span>
          ${badgeHtml}
        </div>
        <span class="plan-name" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
      `;

      card.addEventListener('click', () => this.callbacks.onSelectPlan(item.id));
      this.planStripEl.appendChild(card);

      if (isActive) {
        activeCardEl = card;
      }
    }

    if (activeCardEl) {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      activeCardEl.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        inline: 'nearest',
        block: 'nearest',
      });
    }
  }

  private renderCriticPanel(): void {
    const active = this.items.find((i) => i.id === this.activePlanId);
    if (!active) {
      this.criticPanelEl.innerHTML = '';
      return;
    }

    if (active.kind === 'custom-image') {
      const aspect =
        active.spec.naturalHeight > 0
          ? active.spec.naturalWidth / active.spec.naturalHeight
          : 1;
      const heightM = active.spec.realWidthMeters / aspect;
      this.criticPanelEl.innerHTML = `
        <div class="drawer-section">
          <div class="verdict-hero">
            <div>
              <p class="eyebrow" style="color: var(--cyan);">Custom 2D Image Overlay</p>
              <h2 id="critic-heading" class="drawer-heading" style="margin-top: 4px;">${escapeHtml(active.title)}</h2>
            </div>
            <span class="grade-badge" data-tier="custom">2D AR</span>
          </div>
          <p class="verdict-summary">
            Chroma-keyed 2D floorplan anchored at origin datum (${active.spec.originU.toFixed(2)}, ${active.spec.originV.toFixed(2)})
            with ${active.spec.extrudeWalls ? '3D extruded walls & furniture enabled' : 'flat passthrough floor projection'}.
          </p>
          <div class="cal-metrics">
            <div class="metric-tile">
              <span class="metric-tile-label">Footprint</span>
              <span class="metric-tile-val">${active.spec.realWidthMeters.toFixed(2)} × ${heightM.toFixed(2)} m</span>
            </div>
            <div class="metric-tile">
              <span class="metric-tile-label">Chroma-Key</span>
              <span class="metric-tile-val">${active.spec.keyEnabled ? `Tol ${active.spec.keyThreshold.toFixed(2)}` : 'Off'}</span>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const plan = active.plan;
    const critique = active.critique;
    const breakdown = computeFlooringBreakdown(plan, critique);
    const totalSqFt =
      breakdown.total ||
      breakdown.carpet + breakdown.laminate + breakdown.tile + breakdown.concrete ||
      1;
    const pct = (v: number) => `${Math.max(0, (v / totalSqFt) * 100).toFixed(1)}%`;

    if (!critique) {
      this.criticPanelEl.innerHTML = `
        <div class="drawer-section">
          <div class="verdict-hero">
            <div>
              <p class="eyebrow" style="color: var(--cyan);">Uploaded Studio Plan</p>
              <h2 id="critic-heading" class="drawer-heading" style="margin-top: 4px;">${escapeHtml(plan.name)}</h2>
            </div>
            <span class="grade-badge" data-tier="custom">JSON</span>
          </div>
          <p class="verdict-summary">${escapeHtml(plan.summary)}</p>
        </div>
        ${this.renderFlooringSectionHtml(breakdown, totalSqFt, pct)}
      `;
      return;
    }

    const tier = getScoreTier(critique.overallScore);
    const shinesHtml = critique.shines
      .slice(0, 5)
      .map(
        (line) =>
          `<li><span class="verdict-bullet is-good" aria-hidden="true"></span><span>${escapeHtml(line)}</span></li>`,
      )
      .join('');

    const lacksHtml = critique.lacks
      .slice(0, 4)
      .map(
        (line) =>
          `<li><span class="verdict-bullet is-warn" aria-hidden="true"></span><span>${escapeHtml(line)}</span></li>`,
      )
      .join('');

    const categoryRowsHtml = Object.entries(critique.categoryScores)
      .map(([key, val]) => {
        const label = CATEGORY_LABELS[key] ?? key;
        const widthPct = Math.max(0, Math.min(100, val * 10));
        const fillClass = val >= 9.0 ? 'is-high' : val < 7.0 ? 'is-low' : '';
        return `
          <div class="cat-row">
            <span class="cat-name">${escapeHtml(label)}</span>
            <span class="cat-val">${val.toFixed(1)}</span>
            <div class="cat-track">
              <div class="cat-fill ${fillClass}" style="width: ${widthPct.toFixed(1)}%;"></div>
            </div>
          </div>
        `;
      })
      .join('');

    this.criticPanelEl.innerHTML = `
      <div class="drawer-section">
        <div class="verdict-hero">
          <div class="verdict-score-block">
            <span class="verdict-score-num">${critique.overallScore.toFixed(2)}</span>
            <span class="verdict-score-denom">/ 10</span>
          </div>
          <span class="grade-badge" data-tier="${tier}">${escapeHtml(critique.grade)}</span>
        </div>
        <div>
          <h2 id="critic-heading" class="drawer-heading">${escapeHtml(plan.name)}</h2>
          <p class="verdict-summary" style="margin-top: 6px;">${escapeHtml(plan.summary)}</p>
        </div>
      </div>

      ${
        shinesHtml
          ? `<div class="drawer-section">
              <h3 class="drawer-subhead" style="color: var(--emerald);">Where It Shines</h3>
              <ul class="verdict-list">${shinesHtml}</ul>
            </div>`
          : ''
      }

      ${
        lacksHtml
          ? `<div class="drawer-section">
              <h3 class="drawer-subhead" style="color: var(--coral);">Where It Lacks</h3>
              <ul class="verdict-list">${lacksHtml}</ul>
            </div>`
          : ''
      }

      ${this.renderFlooringSectionHtml(breakdown, totalSqFt, pct)}

      <div class="drawer-section">
        <h3 class="drawer-subhead">10-Category Impartial Score</h3>
        <div class="cat-bars">${categoryRowsHtml}</div>
      </div>
    `;
  }

  private renderFlooringSectionHtml(
    b: FlooringBreakdownSqFt,
    totalSqFt: number,
    pct: (v: number) => string,
  ): string {
    return `
      <div class="drawer-section">
        <div class="drawer-section-head">
          <h3 class="drawer-subhead">Flooring Breakdown</h3>
          <span class="mono" style="font-size: 11px; color: var(--ink-secondary);">${Math.round(totalSqFt)} sq ft</span>
        </div>
        <div class="flooring-bar" aria-label="Flooring material ratio">
          <div class="flooring-seg-carpet" style="width: ${pct(b.carpet)};" title="Carpet"></div>
          <div class="flooring-seg-laminate" style="width: ${pct(b.laminate)};" title="Laminate"></div>
          <div class="flooring-seg-tile" style="width: ${pct(b.tile)};" title="Tile"></div>
          <div class="flooring-seg-concrete" style="width: ${pct(b.concrete)};" title="Concrete"></div>
        </div>
        <div class="flooring-legend">
          <div class="flooring-item">
            <span class="flooring-item-left"><span class="flooring-swatch flooring-seg-carpet"></span>Carpet</span>
            <span class="mono">${Math.round(b.carpet)} sf</span>
          </div>
          <div class="flooring-item">
            <span class="flooring-item-left"><span class="flooring-swatch flooring-seg-laminate"></span>Laminate</span>
            <span class="mono">${Math.round(b.laminate)} sf</span>
          </div>
          <div class="flooring-item">
            <span class="flooring-item-left"><span class="flooring-swatch flooring-seg-tile"></span>Tile</span>
            <span class="mono">${Math.round(b.tile)} sf</span>
          </div>
          <div class="flooring-item">
            <span class="flooring-item-left"><span class="flooring-swatch flooring-seg-concrete"></span>Concrete</span>
            <span class="mono">${Math.round(b.concrete)} sf</span>
          </div>
        </div>
      </div>
    `;
  }

  public getRoomPresets(): RoomTeleportPreset[] {
    return this.roomPresets;
  }

  public getViewStyle(): ViewStyleMode {
    return this.viewStyle;
  }

  public getCameraMode(): CameraControlMode {
    return this.cameraMode;
  }

  public getDrawerTab(): 'setup' | 'critic' {
    return this.drawerTab;
  }

  public getMinimapVisible(): boolean {
    return this.minimapVisible;
  }

  private setCalMapPickSlot(slot: 'A' | 'B'): void {
    this.calMapPickSlot = slot;
    this.calPickABtn.classList.toggle('is-active', slot === 'A');
    this.calPickABtn.setAttribute('aria-pressed', String(slot === 'A'));
    this.calPickBBtn.classList.toggle('is-active', slot === 'B');
    this.calPickBBtn.setAttribute('aria-pressed', String(slot === 'B'));
    this.updateCalMapCaption();
  }

  private updateCalMapCaption(): void {
    if (this.calMapHoverId) {
      const lm = LANDMARKS_BY_ID[this.calMapHoverId];
      if (lm) {
        const slotLabel =
          this.calibrationState?.mode === 'one-point' || this.calMapPickSlot === 'A' ? '①' : '②';
        this.calMapCaptionEl.textContent = `Tap to set ${slotLabel}: ${lm.shortLabel}`;
        return;
      }
    }
    this.calMapCaptionEl.textContent = 'Tap a dot on the map or choose a preset pair';
  }

  private syncCalibrationMapSize(): void {
    if (!this.calMapCtx) return;
    const rect = this.calMapCanvas.getBoundingClientRect();
    const cssW = Math.max(200, Math.round(rect.width || 298));
    const cssH = Math.max(150, Math.round(rect.height || 186));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.calMapCssW = cssW;
    this.calMapCssH = cssH;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (this.calMapCanvas.width !== pxW || this.calMapCanvas.height !== pxH) {
      this.calMapCanvas.width = pxW;
      this.calMapCanvas.height = pxH;
    }
    this.calMapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private computeCalMapTransform(): { scale: number; offsetX: number; offsetY: number } {
    const padX = 24;
    const padY = 18;
    const availW = Math.max(40, this.calMapCssW - padX * 2);
    const availH = Math.max(40, this.calMapCssH - padY * 2);
    const boundsW = SHELL_DATA.bounds.width || 667.82;
    const boundsH = SHELL_DATA.bounds.height || 661.82;
    const scale = Math.min(availW / boundsW, availH / boundsH);
    const offsetX = (this.calMapCssW - boundsW * scale) * 0.5;
    const offsetY = (this.calMapCssH - boundsH * scale) * 0.5;
    return { scale, offsetX, offsetY };
  }

  private findCalMapLandmarkAtClient(clientX: number, clientY: number): LandmarkId | null {
    const tr = this.calMapTransform ?? this.computeCalMapTransform();
    const rect = this.calMapCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const px = clientX - rect.left;
    const py = clientY - rect.top;

    let bestId: LandmarkId | null = null;
    let bestDist = 24;
    for (const lm of LANDMARKS) {
      const lx = tr.offsetX + lm.xIn * tr.scale;
      const ly = tr.offsetY + lm.yIn * tr.scale;
      const dist = Math.hypot(px - lx, py - ly);
      if (dist <= bestDist) {
        bestDist = dist;
        bestId = lm.id;
      }
    }
    return bestId;
  }

  private renderCalibrationMiniMap(): void {
    const ctx = this.calMapCtx;
    if (!ctx) return;

    const w = this.calMapCssW;
    const h = this.calMapCssH;
    const tr = this.computeCalMapTransform();
    this.calMapTransform = tr;

    const toX = (xIn: number) => tr.offsetX + xIn * tr.scale;
    const toY = (yIn: number) => tr.offsetY + yIn * tr.scale;

    // 1. Warm Obsidian backdrop + faint architectural datum grid
    ctx.fillStyle = '#0A0A09';
    ctx.fillRect(0, 0, w, h);

    const gridStep = 120 * tr.scale;
    if (gridStep >= 10) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = tr.offsetX % gridStep; x < w; x += gridStep) {
        const rx = Math.round(x) + 0.5;
        ctx.moveTo(rx, 0);
        ctx.lineTo(rx, h);
      }
      for (let y = tr.offsetY % gridStep; y < h; y += gridStep) {
        const ry = Math.round(y) + 0.5;
        ctx.moveTo(0, ry);
        ctx.lineTo(w, ry);
      }
      ctx.stroke();
    }

    // 2. Shell interior subtle fill + Perimeter Walls
    if (SHELL_DATA.perimeterWalls.length > 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.beginPath();
      const first = SHELL_DATA.perimeterWalls[0];
      ctx.moveTo(toX(first.x1), toY(first.y1));
      for (const pw of SHELL_DATA.perimeterWalls) {
        ctx.lineTo(toX(pw.x2), toY(pw.y2));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(243, 242, 238, 0.6)';
      ctx.lineWidth = 1.65;
      ctx.lineCap = 'square';
      ctx.beginPath();
      for (const pw of SHELL_DATA.perimeterWalls) {
        ctx.moveTo(toX(pw.x1), toY(pw.y1));
        ctx.lineTo(toX(pw.x2), toY(pw.y2));
      }
      ctx.stroke();
    }

    // 3. Central Stairs treads + label
    const st = SHELL_DATA.stairs;
    if (st) {
      const sx = toX(st.x);
      const sy = toY(st.y);
      const sw = st.width * tr.scale;
      const sh = st.height * tr.scale;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.fillRect(sx, sy, sw, sh);
      ctx.strokeStyle = 'rgba(243, 242, 238, 0.42)';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx, sy, sw, sh);

      ctx.beginPath();
      for (let i = 1; i < 8; i += 1) {
        const ty = sy + (sh * i) / 8;
        ctx.moveTo(sx, ty);
        ctx.lineTo(sx + sw, ty);
      }
      ctx.stroke();

      ctx.fillStyle = 'rgba(243, 242, 238, 0.65)';
      ctx.font = '600 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('Stairs', sx + sw + 4, sy + sh * 0.5);
    }

    // 4. Furnace box + label
    const furnace = SHELL_DATA.mep?.furnace;
    if (furnace) {
      const fw = (furnace.width ?? 36) * tr.scale;
      const fd = (furnace.depth ?? 28) * tr.scale;
      const fx = toX(furnace.x) - fw * 0.5;
      const fy = toY(furnace.y) - fd * 0.5;
      ctx.fillStyle = 'rgba(168, 166, 158, 0.22)';
      ctx.strokeStyle = 'rgba(168, 166, 158, 0.65)';
      ctx.lineWidth = 1;
      ctx.fillRect(fx, fy, fw, fd);
      ctx.strokeRect(fx, fy, fw, fd);

      ctx.fillStyle = 'rgba(243, 242, 238, 0.58)';
      ctx.font = '500 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('Furnace', fx + fw + 4, fy + fd * 0.5);
    }

    // 5. Fireplace stone hearth + label (respecting rotationDeg)
    const fp = SHELL_DATA.fireplace;
    if (fp) {
      const fcx = toX(fp.x);
      const fcy = toY(fp.y);
      const rad = ((fp.rotationDeg ?? 0) * Math.PI) / 180;
      const fw = fp.width * tr.scale;
      const fd = fp.depth * tr.scale;
      ctx.save();
      ctx.translate(fcx, fcy);
      ctx.rotate(rad);
      ctx.fillStyle = 'rgba(229, 169, 60, 0.32)';
      ctx.strokeStyle = 'rgba(229, 169, 60, 0.85)';
      ctx.lineWidth = 1.25;
      ctx.fillRect(-fw * 0.5, -fd * 0.5, fw, fd);
      ctx.strokeRect(-fw * 0.5, -fd * 0.5, fw, fd);
      ctx.restore();

      ctx.fillStyle = 'rgba(229, 169, 60, 0.88)';
      ctx.font = '600 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('Fireplace', fcx - 12, fcy);
    }

    // 6. Sliding Glass Door & South Windows
    let slidingDoorPt: { x: number; y: number } | null = null;
    for (const eo of SHELL_DATA.exteriorOpenings) {
      const rad = (eo.rotationDeg * Math.PI) / 180;
      const half = eo.width * 0.5;
      const dx = Math.cos(rad) * half;
      const dy = Math.sin(rad) * half;
      const isDoor = eo.id === 'ext_sliding_door' || eo.kind === 'sliding_door';
      ctx.strokeStyle = isDoor ? '#4CC9F0' : 'rgba(76, 201, 240, 0.78)';
      ctx.lineWidth = isDoor ? 3.2 : 2.2;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(toX(eo.x - dx), toY(eo.y - dy));
      ctx.lineTo(toX(eo.x + dx), toY(eo.y + dy));
      ctx.stroke();

      if (isDoor) {
        slidingDoorPt = { x: toX(eo.x), y: toY(eo.y) };
      }
    }

    if (slidingDoorPt) {
      ctx.fillStyle = 'rgba(76, 201, 240, 0.9)';
      ctx.font = '600 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText('Sliding', slidingDoorPt.x - 11, slidingDoorPt.y - 4.5);
      ctx.fillText('Door', slidingDoorPt.x - 11, slidingDoorPt.y + 4.5);
    }

    // South window wall label
    ctx.fillStyle = 'rgba(76, 201, 240, 0.72)';
    ctx.font = '500 8.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('Windows', toX(310), Math.min(h - 11, toY(658.86) + 4));

    const state = this.calibrationState;
    const isTwoPoint = state?.mode !== 'one-point';
    const lmA = state ? LANDMARKS_BY_ID[state.landmarkA] : LANDMARKS[0];
    const lmB = state && isTwoPoint ? LANDMARKS_BY_ID[state.landmarkB] : null;

    // 7. Dashed calibration vector + distance pill between ① and ②
    if (lmA && lmB) {
      const ax = toX(lmA.xIn);
      const ay = toY(lmA.yIn);
      const bx = toX(lmB.xIn);
      const by = toY(lmB.yIn);

      ctx.save();
      const grad = ctx.createLinearGradient(ax, ay, bx, by);
      grad.addColorStop(0, '#E5A93C');
      grad.addColorStop(1, '#4CC9F0');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.75;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.restore();

      // Distance pill offset perpendicular toward basement center so it never touches ① or ②
      const distText = `${getLandmarkPairDistance(lmA.id, lmB.id).feetInches} apart`;
      ctx.font = '600 8.5px "JetBrains Mono", monospace';
      const tw = ctx.measureText(distText).width;
      const pw = tw + 10;
      const ph = 15;
      const rawMidX = (ax + bx) * 0.5;
      const rawMidY = (ay + by) * 0.5;
      const vx = bx - ax;
      const vy = by - ay;
      const vLen = Math.hypot(vx, vy) || 1;
      let nx = -vy / vLen;
      let ny = vx / vLen;
      const centerX = toX(330);
      const centerY = toY(360);
      if (nx * (centerX - rawMidX) + ny * (centerY - rawMidY) < 0) {
        nx = -nx;
        ny = -ny;
      }
      const pushDist = Math.abs(nx) > Math.abs(ny) ? pw * 0.5 + 10 : 18;
      const midX = Math.max(pw * 0.5 + 4, Math.min(w - pw * 0.5 - 4, rawMidX + nx * pushDist));
      const midY = Math.max(ph * 0.5 + 4, Math.min(h - ph * 0.5 - 4, rawMidY + ny * pushDist));

      ctx.fillStyle = 'rgba(10, 10, 9, 0.94)';
      ctx.strokeStyle = 'rgba(76, 201, 240, 0.48)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(midX - pw * 0.5, midY - ph * 0.5, pw, ph, 3);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#F3F2EE';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(distText, midX, midY + 0.5);
    }

    // 8. All 8 Landmarks (unselected dots first, then ① and ② badges on top)
    for (const lm of LANDMARKS) {
      if (lm.id === lmA?.id || lm.id === lmB?.id) continue;
      const lx = toX(lm.xIn);
      const ly = toY(lm.yIn);
      const hovered = lm.id === this.calMapHoverId;

      if (hovered) {
        ctx.fillStyle = 'rgba(229, 169, 60, 0.24)';
        ctx.beginPath();
        ctx.arc(lx, ly, 8.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = '#0A0A09';
      ctx.beginPath();
      ctx.arc(lx, ly, hovered ? 5.2 : 4.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = hovered ? '#F3F2EE' : 'rgba(243, 242, 238, 0.58)';
      ctx.beginPath();
      ctx.arc(lx, ly, hovered ? 3.8 : 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    const drawAnchorBadge = (x: number, y: number, num: '1' | '2', color: string, glow: string) => {
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0A0A09';
      ctx.beginPath();
      ctx.arc(x, y, 9.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 8.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0A0A09';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(num, x, y + 0.5);
    };

    if (lmB) {
      drawAnchorBadge(toX(lmB.xIn), toY(lmB.yIn), '2', '#4CC9F0', 'rgba(76, 201, 240, 0.25)');
    }
    if (lmA) {
      drawAnchorBadge(toX(lmA.xIn), toY(lmA.yIn), '1', '#E5A93C', 'rgba(229, 169, 60, 0.28)');
    }
  }

  public dispose(): void {
    this.calMapResizeObserver?.disconnect();
    this.calMapResizeObserver = null;
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.root.innerHTML = '';
  }
}
