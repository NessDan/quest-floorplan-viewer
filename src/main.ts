import './styles/main.css';
import * as THREE from 'three';
import { BUILT_IN_PLANS, SHELL_DATA } from './data';
import {
  buildArchitecturalPlanGroup,
  buildCustomImagePlanGroup,
  createStudioEnvironment,
  getRoomSpawnPresetsMeters,
  type StudioEnvironmentHandle,
} from './scene';
import type {
  BuiltPlanHandles,
  CustomImagePlanSpec,
  FloorPlan,
  RoomTeleportPreset,
  SavedCalibrationState,
  ViewStyleMode,
  WalkTelemetry,
} from './types';
import {
  AppShell,
  toArchitecturalItem,
  toCustomImageItem,
  type CameraControlMode,
  type UnifiedPlanItem,
} from './ui/appShell';
import { CustomUploadModal } from './ui/customUploadModal';
import { MinimapRadar } from './ui/minimap';
import { DesktopViewportController, XrSessionController } from './xr';

const VIEW_STYLE_LABELS: Record<ViewStyleMode, string> = {
  full: 'Full 3D',
  cutaway: '42" Cutaway',
  blueprint: 'AR Blueprint',
  xray: 'Structural X-Ray',
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function showWebGlFallback(message?: string): void {
  const fallback = document.getElementById('webgl-fallback');
  const msgEl = document.getElementById('webgl-fallback-message');
  if (msgEl && message) {
    msgEl.textContent = message;
  }
  if (fallback) {
    fallback.hidden = false;
  }
}

function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer | null {
  try {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.xr.enabled = true;
    return renderer;
  } catch {
    return null;
  }
}

function bootstrap(): void {
  const canvas = document.getElementById('viewport-canvas') as HTMLCanvasElement | null;
  const hudRoot = document.getElementById('hud-root');
  const modalRoot = document.getElementById('modal-root');

  if (!canvas || !hudRoot || !modalRoot) {
    showWebGlFallback('Required application mount elements are missing.');
    return;
  }

  const renderer = createRenderer(canvas);
  if (!renderer) {
    showWebGlFallback(
      'WebGL2 failed to initialize on this browser or GPU. Enable hardware acceleration or open in Chrome, Edge, Safari, or the Meta Quest Browser.',
    );
    return;
  }

  // ---- Core Three.js Stage ----
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    46,
    Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
    0.05,
    180,
  );
  scene.add(camera);

  const studioEnv: StudioEnvironmentHandle = createStudioEnvironment(renderer, scene);

  const planAnchorGroup = new THREE.Group();
  planAnchorGroup.name = 'PlanAnchorGroup';
  scene.add(planAnchorGroup);

  // ---- Application State ----
  const planItems: UnifiedPlanItem[] = BUILT_IN_PLANS.map((plan) => toArchitecturalItem(plan));
  const defaultPlan =
    planItems.find((item) => item.id === 'c2-clean-west-sanctuary') ?? planItems[0];
  const defaultPrev =
    planItems.find((item) => item.id === 'c1-clean-sunlit-hearth') ??
    planItems.find((item) => item.id !== defaultPlan?.id) ??
    null;

  let activePlanId = defaultPlan?.id ?? '';
  let previousPlanId: string | null = defaultPrev?.id ?? null;
  let viewStyle: ViewStyleMode = 'full';
  let xrHideExteriorWalls = false;
  let xrOpacity = 1;
  let activeHandles: BuiltPlanHandles | null = null;
  let activeRoomPresets: RoomTeleportPreset[] = [];
  let lastTelemetryTime = 0;

  const getActiveItem = (): UnifiedPlanItem | undefined =>
    planItems.find((item) => item.id === activePlanId);

  const getArchitecturalPlans = (): FloorPlan[] =>
    planItems
      .filter(
        (item): item is Extract<UnifiedPlanItem, { kind: 'architectural' }> =>
          item.kind === 'architectural',
      )
      .map((item) => item.plan);

  // ---- Controllers (Desktop + WebXR) ----
  let appShell: AppShell;
  let minimap: MinimapRadar;
  let uploadModal: CustomUploadModal;

  const desktopControls = new DesktopViewportController(camera, canvas, {
    callbacks: {
      onModeChange: (mode) => {
        appShell.setCameraMode(mode);
        appShell.showToast(
          mode === 'walk' ? '5\'8" First-Person Walk Active' : 'Architectural Orbit Dollhouse',
          mode === 'walk' ? 'amber' : 'cyan',
          1700,
        );
      },
      onPointerLockChange: (locked) => {
        appShell.setPointerLocked(locked);
      },
    },
  });

  const xrController = new XrSessionController({
    renderer,
    scene,
    camera,
    planAnchorGroup,
    callbacks: {
      onSessionModeChange: (mode, status) => {
        const isAr = mode === 'ar';
        const isPresenting = mode !== 'none';
        studioEnv.setXrPassthroughMode(isAr);
        desktopControls.setEnabled(!isPresenting);
        appShell.setXrCapabilityStatus(status);

        const activeItem = getActiveItem();
        if (!isAr) {
          // Ensure clean desktop/VR anchor identity & exterior ground visibility
          planAnchorGroup.position.set(0, 0, 0);
          planAnchorGroup.rotation.set(0, 0, 0);
          planAnchorGroup.scale.setScalar(1);
          planAnchorGroup.visible = true;
          studioEnv.setExteriorGroundVisible(activeItem?.kind === 'architectural');
          xrHideExteriorWalls = false;
          xrOpacity = 1;
          activeHandles?.setHideExteriorWalls(false);
          activeHandles?.setOpacity(1);
        } else {
          const cal = xrController.getCalibrationState();
          xrHideExteriorWalls = cal.hideExteriorWallsInAr;
          xrOpacity = cal.opacity;
          activeHandles?.setHideExteriorWalls(xrHideExteriorWalls);
          activeHandles?.setOpacity(xrOpacity);
        }
      },
      onSelectPlan: (planId) => {
        selectPlan(planId, { announce: true });
      },
      onPrevPlan: () => stepPlan(-1),
      onNextPlan: () => stepPlan(1),
      onFlipAB: () => flipABPlan(),
      onViewStyleChange: (mode) => applyViewStyle(mode, false),
      onHideExteriorWallsChange: (hide) => {
        if (xrController.isPresenting()) {
          xrHideExteriorWalls = hide;
          activeHandles?.setHideExteriorWalls(hide);
        }
      },
      onOpacityChange: (opacity) => {
        if (xrController.isPresenting()) {
          xrOpacity = opacity;
          activeHandles?.setOpacity(opacity);
        }
      },
      onCalibrationChange: (state) => {
        appShell.setCalibrationState(state);
      },
      onToast: (message, tone) => {
        const mappedTone = tone === 'ok' ? 'emerald' : tone === 'warn' ? 'coral' : 'cyan';
        appShell.showToast(message, mappedTone);
      },
    },
  });

  // ---- UI Modules ----
  appShell = new AppShell(hudRoot, {
    onSelectPlan: (planId) => selectPlan(planId, { announce: false }),
    onPrevPlan: () => stepPlan(-1),
    onNextPlan: () => stepPlan(1),
    onFlipAB: () => flipABPlan(),
    onViewStyleChange: (mode) => applyViewStyle(mode, true),
    onCameraModeChange: (mode: CameraControlMode) => {
      desktopControls.setMode(mode);
      appShell.setCameraMode(mode);
    },
    onEnterAr: () => {
      void handleEnterAr();
    },
    onEnterVr: () => {
      void handleEnterVr();
    },
    onRoomTeleport: (preset) => {
      if (xrController.getActiveMode() === 'vr') {
        xrController.teleportVrToPreset(preset);
      } else {
        desktopControls.flyToRoomPreset(preset, {
          enterWalk: desktopControls.getMode() === 'walk',
          durationSec: 0.34,
        });
      }
      appShell.showToast(`Jumped to ${preset.label}`, 'amber', 1500);
    },
    onOpenCustomModal: () => {
      desktopControls.exitPointerLock();
      uploadModal.open();
    },
    onToggleMinimap: () => {
      minimap.setVisible(!minimap.isVisible());
    },
    onCalibrationChange: (patch: Partial<SavedCalibrationState>) => {
      const updated = xrController.updateCalibrationState(patch);
      appShell.setCalibrationState(updated);
    },
    onResetAnchor: () => {
      xrController.resetCalibrationAnchor();
      appShell.showToast('AR anchor cleared — ready to point & snap', 'cyan');
    },
    onTouchMoveChange: (forward, right) => {
      desktopControls.setVirtualJoystick(right, forward);
    },
  });

  minimap = new MinimapRadar(hudRoot, {
    onTeleport: (xM, zM) => {
      if (xrController.getActiveMode() === 'vr') {
        xrController.teleportVrToMeters(xM, zM);
      } else {
        desktopControls.teleportToMeters(xM, zM, undefined, {
          enterWalk: desktopControls.getMode() === 'walk',
          durationSec: 0.28,
        });
      }
      updateTelemetryImmediate();
    },
    onVisibilityChange: (visible) => {
      appShell.setMinimapVisible(visible);
    },
  });

  uploadModal = new CustomUploadModal(modalRoot, {
    onLoadJsonPlan: (plan: FloorPlan) => {
      const item = toArchitecturalItem(plan);
      planItems.push(item);
      appShell.setActiveGroup('custom');
      selectPlan(item.id, { announce: true, resetCamera: false });
      appShell.showToast(`Loaded Studio JSON: ${plan.name}`, 'emerald', 2800);
    },
    onLoadCustomImage: (spec: CustomImagePlanSpec) => {
      const item = toCustomImageItem(spec);
      planItems.push(item);
      appShell.setActiveGroup('custom');
      selectPlan(item.id, { announce: true, resetCamera: false });
      appShell.showToast(`Loaded 2D Image: ${spec.name}`, 'emerald', 2800);
    },
  });

  // ---- Core Actions ----
  async function handleEnterAr(): Promise<void> {
    try {
      if (xrController.getActiveMode() === 'ar') {
        await xrController.exitXr();
        return;
      }
      if (xrController.isPresenting()) {
        await xrController.exitXr();
      }
      const started = await xrController.enterAr();
      if (!started) {
        appShell.showToast(
          'WebXR Mixed Reality requires the Meta Quest Browser (HTTPS).',
          'cyan',
          3200,
        );
      }
    } catch {
      appShell.showToast('Could not start AR session on this device.', 'coral', 3000);
    }
  }

  async function handleEnterVr(): Promise<void> {
    try {
      if (xrController.getActiveMode() === 'vr') {
        await xrController.exitXr();
        return;
      }
      if (xrController.isPresenting()) {
        await xrController.exitXr();
      }
      const walkPose = desktopControls.getWalkPositionMeters();
      const started = await xrController.enterVr(walkPose);
      if (!started) {
        appShell.showToast(
          'WebXR VR requires a connected VR headset or Meta Quest Browser.',
          'cyan',
          3200,
        );
      }
    } catch {
      appShell.showToast('Could not start VR session on this device.', 'coral', 3000);
    }
  }

  function applyViewStyle(mode: ViewStyleMode, showFeedback: boolean): void {
    viewStyle = mode;
    activeHandles?.setViewStyle(mode);
    appShell.setViewStyle(mode);
    xrController.setViewStyle(mode);
    if (showFeedback) {
      appShell.showToast(`View: ${VIEW_STYLE_LABELS[mode]}`, mode === 'xray' ? 'cyan' : 'amber', 1400);
    }
  }

  function mountActivePlan(options: { resetCamera?: boolean; resetWalkPosition?: boolean } = {}): void {
    const item = getActiveItem();
    if (!item) return;

    // Dispose previous plan meshes/materials cleanly (zero GPU leaks across rapid swaps)
    if (activeHandles) {
      planAnchorGroup.remove(activeHandles.root);
      activeHandles.dispose();
      activeHandles = null;
    }

    const isAr = xrController.getActiveMode() === 'ar';
    const isPresenting = xrController.isPresenting();
    const effectiveHideExt = isPresenting ? xrHideExteriorWalls : false;
    const effectiveOpacity = isPresenting ? xrOpacity : 1;

    if (item.kind === 'architectural') {
      const plan = item.plan;
      activeHandles = buildArchitecturalPlanGroup(SHELL_DATA, plan, {
        viewStyle,
        hideExteriorWalls: effectiveHideExt,
        opacity: effectiveOpacity,
        showCeiling: true,
      });
      planAnchorGroup.add(activeHandles.root);

      if (!isAr) {
        studioEnv.setExteriorGroundVisible(true);
      }

      activeRoomPresets = getRoomSpawnPresetsMeters(SHELL_DATA, plan);
      appShell.setRoomPresets(activeRoomPresets);
      minimap.setPlan(SHELL_DATA, plan);
      desktopControls.setPlanContext(SHELL_DATA, plan, {
        resetCamera: options.resetCamera,
        resetWalkPosition: options.resetWalkPosition,
      });

      xrController.setPlanContext({
        shell: SHELL_DATA,
        plans: getArchitecturalPlans(),
        activePlan: plan,
        previousPlanId,
        isCustomImageMode: false,
        roomPresets: activeRoomPresets,
        viewStyle,
        hideExteriorWalls: effectiveHideExt,
      });
    } else {
      const spec = item.spec;
      activeHandles = buildCustomImagePlanGroup(spec);
      activeHandles.setViewStyle(viewStyle);
      if (isPresenting) {
        activeHandles.setOpacity(effectiveOpacity);
      }
      planAnchorGroup.add(activeHandles.root);

      if (!isAr) {
        studioEnv.setExteriorGroundVisible(false);
      }

      const aspect = spec.naturalHeight > 0 ? spec.naturalWidth / spec.naturalHeight : 1;
      const realHeightM = spec.realWidthMeters / aspect;
      const centerX = (0.5 - spec.originU) * spec.realWidthMeters;
      const centerZ = (0.5 - spec.originV) * realHeightM;
      activeRoomPresets = [
        { id: 'datum', label: 'Origin ◈', xM: 0, zM: 0, yawRad: 0 },
        { id: 'center', label: 'Plan Center', xM: centerX, zM: centerZ, yawRad: 0 },
      ];
      appShell.setRoomPresets(activeRoomPresets);
      minimap.setCustomImage(spec);
      desktopControls.setCustomImageContext(
        spec.realWidthMeters,
        realHeightM,
        spec.originU,
        spec.originV,
      );

      xrController.setPlanContext({
        shell: SHELL_DATA,
        plans: getArchitecturalPlans(),
        activePlan: null,
        previousPlanId,
        isCustomImageMode: true,
        roomPresets: activeRoomPresets,
        viewStyle,
        hideExteriorWalls: true,
      });
    }

    appShell.setPlans(planItems, activePlanId, previousPlanId);
    updateTelemetryImmediate();
  }

  function selectPlan(
    planId: string,
    options: { announce?: boolean; resetCamera?: boolean; resetWalkPosition?: boolean } = {},
  ): void {
    const target = planItems.find((item) => item.id === planId);
    if (!target) return;

    if (planId !== activePlanId) {
      previousPlanId = activePlanId;
      activePlanId = planId;
    }

    mountActivePlan({
      resetCamera: options.resetCamera,
      resetWalkPosition: options.resetWalkPosition,
    });

    if (options.announce) {
      const scoreText =
        target.kind === 'architectural' && target.critique
          ? ` · ${target.critique.overallScore.toFixed(2)} ${target.critique.grade}`
          : '';
      appShell.showToast(`${target.shortCode.toUpperCase()} — ${target.title}${scoreText}`, 'amber', 1800);
    }
  }

  function stepPlan(delta: -1 | 1): void {
    const filtered = appShell.getFilteredPlans();
    const list = filtered.length > 0 ? filtered : planItems;
    if (list.length === 0) return;

    const currentIdx = list.findIndex((item) => item.id === activePlanId);
    const nextIdx =
      currentIdx === -1 ? 0 : (currentIdx + delta + list.length) % list.length;
    selectPlan(list[nextIdx].id, { announce: true });
  }

  function flipABPlan(): void {
    if (!previousPlanId || previousPlanId === activePlanId) {
      stepPlan(1);
      return;
    }
    const target = planItems.find((i) => i.id === previousPlanId);
    if (!target) {
      stepPlan(1);
      return;
    }
    selectPlan(target.id, { announce: true });
  }

  function updateTelemetryImmediate(): void {
    const activeItem = getActiveItem();
    if (!activeItem) return;

    if (activeItem.kind === 'architectural') {
      const telemetry = desktopControls.getTelemetry();
      if (telemetry) {
        appShell.setTelemetry(telemetry);
      }
    } else {
      const spec = activeItem.spec;
      const customTelemetry: WalkTelemetry = {
        roomName: spec.name,
        category: 'custom',
        flooring: 'open',
        areaSqFt: 0,
        ceilingHeightIn: 108,
        ceilingLabel: spec.extrudeWalls
          ? `${(spec.wallHeightMeters / 0.3048).toFixed(1)}' Extruded 2D`
          : 'Flat 2D Overlay',
        xIn: 0,
        yIn: 0,
      };
      appShell.setTelemetry(customTelemetry);
    }
  }

  // ---- Keyboard Shortcuts (Guarded against form inputs & modal) ----
  const handleKeyDown = (ev: KeyboardEvent): void => {
    if (uploadModal.getIsOpen()) return;
    if (isEditableTarget(ev.target)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

    if (ev.key === 'Tab' && !ev.shiftKey) {
      ev.preventDefault();
      flipABPlan();
      return;
    }

    switch (ev.key) {
      case '[':
        ev.preventDefault();
        stepPlan(-1);
        break;
      case ']':
        ev.preventDefault();
        stepPlan(1);
        break;
      case '1':
        applyViewStyle('full', true);
        break;
      case '2':
        applyViewStyle('cutaway', true);
        break;
      case '3':
        applyViewStyle('blueprint', true);
        break;
      case '4':
        applyViewStyle('xray', true);
        break;
      case 'v':
      case 'V':
        desktopControls.toggleMode();
        break;
      case '\\':
        ev.preventDefault();
        appShell.setFocusMode(!appShell.getFocusMode());
        break;
      case 'm':
      case 'M':
        minimap.setVisible(!minimap.isVisible());
        break;
      default:
        break;
    }
  };
  window.addEventListener('keydown', handleKeyDown);

  // ---- Responsive Resize Handling ----
  const handleResize = (): void => {
    if (xrController.isPresenting()) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
  };
  window.addEventListener('resize', handleResize);

  // ---- Initial State Hydration ----
  appShell.setCalibrationState(xrController.getCalibrationState());
  appShell.setMinimapVisible(minimap.isVisible());
  mountActivePlan({ resetCamera: true, resetWalkPosition: true });

  void xrController
    .queryCapabilities()
    .then((status) => {
      appShell.setXrCapabilityStatus(status);
    })
    .catch(() => {
      appShell.setXrCapabilityStatus(xrController.getCapabilityStatus());
    });

  // ---- Unified Render Loop (Desktop + WebXR) ----
  let lastFrameMs = 0;
  const tmpXrCamPos = new THREE.Vector3();

  renderer.setAnimationLoop((timeMs: number, xrFrame?: XRFrame) => {
    const dt = lastFrameMs > 0 ? Math.min(0.05, Math.max(0.001, (timeMs - lastFrameMs) / 1000)) : 0.016;
    lastFrameMs = timeMs;

    const xrMode = xrController.getActiveMode();
    if (xrMode !== 'none') {
      xrController.update(dt, xrFrame);
      const xrCam = renderer.xr.getCamera();
      xrCam.getWorldPosition(tmpXrCamPos);
      activeHandles?.updateCeilingVisibility(tmpXrCamPos.y, xrMode);
    } else {
      desktopControls.update(dt);
      const camMode = desktopControls.getMode();
      activeHandles?.updateCeilingVisibility(camera.position.y, camMode);

      const pose = desktopControls.getCameraPoseMeters();
      minimap.setCameraPose(pose.xM, pose.zM, pose.yawRad);

      if (timeMs - lastTelemetryTime > 120) {
        lastTelemetryTime = timeMs;
        updateTelemetryImmediate();
      }
    }

    renderer.render(scene, camera);
  });

  // Clean up on page unload
  window.addEventListener('beforeunload', () => {
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('resize', handleResize);
    renderer.setAnimationLoop(null);
    activeHandles?.dispose();
    xrController.dispose();
    desktopControls.dispose();
    minimap.dispose();
    uploadModal.dispose();
    appShell.dispose();
    studioEnv.dispose();
    renderer.dispose();
  });
}

bootstrap();
