import type {
  BasementShell,
  CustomImagePlanSpec,
  FlooringMaterial,
  FloorPlan,
  RoomZone,
  WallSegment,
} from '../types';

const INCH_TO_M = 0.0254;
const M_TO_INCH = 1 / INCH_TO_M;

const FLOORING_FILL: Record<FlooringMaterial, string> = {
  carpet: 'rgba(217, 167, 106, 0.20)',
  laminate: 'rgba(163, 120, 78, 0.24)',
  tile: 'rgba(124, 156, 176, 0.24)',
  concrete: 'rgba(104, 108, 112, 0.22)',
};

export interface MinimapOptions {
  onTeleport: (xM: number, zM: number) => void;
  onVisibilityChange?: (visible: boolean) => void;
}

interface ViewportTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  widthIn: number;
  heightIn: number;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

function isPointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function formatFeetInchesShort(inches: number): string {
  const totalIn = Math.max(0, Math.round(inches));
  const ft = Math.floor(totalIn / 12);
  const rem = totalIn % 12;
  return `${ft}'${rem}"`;
}

function isPoleEncased(px: number, py: number, walls: WallSegment[], plan: FloorPlan): boolean {
  const maxDistSq = 8.5 * 8.5;
  for (const w of walls) {
    if (pointToSegmentDistSq(px, py, w.x1, w.y1, w.x2, w.y2) <= maxDistSq) {
      return true;
    }
  }
  for (const f of plan.fixtures) {
    const hw = f.width * 0.5 + 4;
    const hd = f.depth * 0.5 + 4;
    if (Math.abs(px - f.x) <= hw && Math.abs(py - f.y) <= hd) {
      return true;
    }
  }
  return false;
}

export class MinimapRadar {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly coordEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly onTeleport: (xM: number, zM: number) => void;
  private readonly onVisibilityChange?: (visible: boolean) => void;
  private readonly resizeObserver: ResizeObserver;

  private shell: BasementShell | null = null;
  private plan: FloorPlan | null = null;
  private customSpec: CustomImagePlanSpec | null = null;
  private customImage: HTMLImageElement | null = null;

  private camXM = 5;
  private camZM = 5;
  private camYawRad = 0;

  private hoverCanvasPt: { x: number; y: number } | null = null;
  private lastTransform: ViewportTransform | null = null;
  private visible = true;
  private cssSize = 224;

  constructor(container: HTMLElement, options: MinimapOptions) {
    this.onTeleport = options.onTeleport;
    this.onVisibilityChange = options.onVisibilityChange;

    this.root = document.createElement('section');
    this.root.className = 'minimap-widget hud-interactive';
    this.root.setAttribute('aria-label', 'Interactive 2D Floorplan Radar');
    this.root.innerHTML = `
      <div class="minimap-header">
        <span class="minimap-title">
          <span class="minimap-dot" aria-hidden="true"></span>
          <span>2D Radar</span>
        </span>
        <button
          type="button"
          class="minimap-close-btn"
          data-action="close-minimap"
          aria-label="Hide 2D Minimap (M)"
          title="Hide Minimap (M)"
        >
          <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div class="minimap-canvas-wrap">
        <canvas class="minimap-canvas" aria-label="Floorplan radar — click anywhere to teleport"></canvas>
      </div>
      <div class="minimap-footer">
        <span class="minimap-coord" data-role="coord">Click map to jump</span>
        <span data-role="hint">N ↑</span>
      </div>
    `;

    container.appendChild(this.root);

    const canvas = this.root.querySelector('canvas');
    const coordEl = this.root.querySelector<HTMLElement>('[data-role="coord"]');
    const statusEl = this.root.querySelector<HTMLElement>('[data-role="hint"]');
    const closeBtn = this.root.querySelector<HTMLButtonElement>('[data-action="close-minimap"]');

    if (!canvas || !coordEl || !statusEl) {
      throw new Error('Failed to initialize MinimapRadar DOM elements.');
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not obtain 2D canvas context for MinimapRadar.');
    }

    this.canvas = canvas;
    this.ctx = ctx;
    this.coordEl = coordEl;
    this.statusEl = statusEl;

    closeBtn?.addEventListener('click', () => {
      this.setVisible(false);
    });

    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.addEventListener('click', this.handleClick);

    this.resizeObserver = new ResizeObserver(() => {
      this.syncCanvasSize();
      this.render();
    });
    this.resizeObserver.observe(this.canvas);

    // Hide floating minimap by default on compact mobile screens (< 640px) so the 3D stage stays clear.
    if (window.innerWidth <= 640) {
      this.setVisible(false);
    }

    this.syncCanvasSize();
  }

  public setPlan(shell: BasementShell, plan: FloorPlan): void {
    this.shell = shell;
    this.plan = plan;
    this.customSpec = null;
    this.customImage = null;
    this.render();
  }

  public setCustomImage(spec: CustomImagePlanSpec): void {
    this.customSpec = spec;
    this.plan = null;
    this.customImage = null;
    const img = new Image();
    img.onload = () => {
      if (this.customSpec?.id === spec.id) {
        this.customImage = img;
        this.render();
      }
    };
    img.src = spec.imageUrl;
    this.render();
  }

  public setCameraPose(xM: number, zM: number, yawRad: number): void {
    const moved =
      Math.abs(xM - this.camXM) > 0.015 ||
      Math.abs(zM - this.camZM) > 0.015 ||
      Math.abs(yawRad - this.camYawRad) > 0.015;
    if (!moved) return;

    this.camXM = xM;
    this.camZM = zM;
    this.camYawRad = yawRad;

    if (this.visible) {
      this.render();
    }
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.classList.toggle('is-hidden', !visible);
    this.root.setAttribute('aria-hidden', String(!visible));
    this.onVisibilityChange?.(visible);
    if (visible) {
      this.syncCanvasSize();
      this.render();
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public dispose(): void {
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('click', this.handleClick);
    this.root.remove();
  }

  private syncCanvasSize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const css = Math.max(120, Math.round(rect.width || 220));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetPx = Math.round(css * dpr);
    this.cssSize = css;
    if (this.canvas.width !== targetPx || this.canvas.height !== targetPx) {
      this.canvas.width = targetPx;
      this.canvas.height = targetPx;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private computeTransform(): ViewportTransform {
    const pad = 12;
    const avail = Math.max(40, this.cssSize - pad * 2);

    if (this.customSpec) {
      const aspect =
        this.customSpec.naturalHeight > 0
          ? this.customSpec.naturalWidth / this.customSpec.naturalHeight
          : 1;
      const wM = Math.max(0.5, this.customSpec.realWidthMeters);
      const hM = wM / aspect;
      const wIn = wM * M_TO_INCH;
      const hIn = hM * M_TO_INCH;
      const scale = Math.min(avail / wIn, avail / hIn);
      const offsetX = pad + (avail - wIn * scale) * 0.5;
      const offsetY = pad + (avail - hIn * scale) * 0.5;
      return { scale, offsetX, offsetY, widthIn: wIn, heightIn: hIn };
    }

    const widthIn = this.shell?.bounds.width ?? 668;
    const heightIn = this.shell?.bounds.height ?? 662;
    const scale = Math.min(avail / widthIn, avail / heightIn);
    const offsetX = pad + (avail - widthIn * scale) * 0.5;
    const offsetY = pad + (avail - heightIn * scale) * 0.5;
    return { scale, offsetX, offsetY, widthIn, heightIn };
  }

  private canvasToMeters(px: number, py: number): { xM: number; zM: number } | null {
    const tr = this.lastTransform ?? this.computeTransform();
    const xIn = (px - tr.offsetX) / tr.scale;
    const yIn = (py - tr.offsetY) / tr.scale;

    if (this.customSpec) {
      const aspect =
        this.customSpec.naturalHeight > 0
          ? this.customSpec.naturalWidth / this.customSpec.naturalHeight
          : 1;
      const wM = Math.max(0.5, this.customSpec.realWidthMeters);
      const hM = wM / aspect;
      const u = Math.max(0, Math.min(1, (xIn * INCH_TO_M) / wM));
      const v = Math.max(0, Math.min(1, (yIn * INCH_TO_M) / hM));
      return {
        xM: (u - this.customSpec.originU) * wM,
        zM: (v - this.customSpec.originV) * hM,
      };
    }

    const clampedX = Math.max(12, Math.min(tr.widthIn - 12, xIn));
    const clampedY = Math.max(12, Math.min(tr.heightIn - 12, yIn));
    return { xM: clampedX * INCH_TO_M, zM: clampedY * INCH_TO_M };
  }

  private metersToCanvas(xM: number, zM: number, tr: ViewportTransform): { x: number; y: number } {
    if (this.customSpec) {
      const aspect =
        this.customSpec.naturalHeight > 0
          ? this.customSpec.naturalWidth / this.customSpec.naturalHeight
          : 1;
      const wM = Math.max(0.5, this.customSpec.realWidthMeters);
      const hM = wM / aspect;
      const u = this.customSpec.originU + xM / wM;
      const v = this.customSpec.originV + zM / hM;
      return {
        x: tr.offsetX + u * tr.widthIn * tr.scale,
        y: tr.offsetY + v * tr.heightIn * tr.scale,
      };
    }
    return {
      x: tr.offsetX + xM * M_TO_INCH * tr.scale,
      y: tr.offsetY + zM * M_TO_INCH * tr.scale,
    };
  }

  private findRoomAtInches(xIn: number, yIn: number): RoomZone | null {
    if (!this.plan) return null;
    for (const room of this.plan.rooms) {
      if (room.polygon.length >= 3 && isPointInPolygon(xIn, yIn, room.polygon)) {
        return room;
      }
    }
    return null;
  }

  private readonly handlePointerMove = (ev: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
    this.hoverCanvasPt = { x: px, y: py };

    const tr = this.lastTransform ?? this.computeTransform();
    const xIn = (px - tr.offsetX) / tr.scale;
    const yIn = (py - tr.offsetY) / tr.scale;

    if (this.customSpec) {
      const pt = this.canvasToMeters(px, py);
      if (pt) {
        this.coordEl.textContent = `${pt.xM.toFixed(1)}m, ${pt.zM.toFixed(1)}m`;
        this.statusEl.textContent = 'Jump';
      }
    } else {
      const room = this.findRoomAtInches(xIn, yIn);
      this.coordEl.textContent = room
        ? room.name
        : `${formatFeetInchesShort(xIn)}, ${formatFeetInchesShort(yIn)}`;
      this.statusEl.textContent = 'Jump';
    }
    this.render();
  };

  private readonly handlePointerLeave = (): void => {
    this.hoverCanvasPt = null;
    this.coordEl.textContent = 'Click map to jump';
    this.statusEl.textContent = 'N ↑';
    this.render();
  };

  private readonly handleClick = (ev: MouseEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
    const target = this.canvasToMeters(px, py);
    if (target) {
      this.onTeleport(target.xM, target.zM);
    }
  };

  private render(): void {
    const ctx = this.ctx;
    const size = this.cssSize;
    const tr = this.computeTransform();
    this.lastTransform = tr;

    // Obsidian stage background
    ctx.fillStyle = '#0A0A09';
    ctx.fillRect(0, 0, size, size);

    // Subtle 5ft (60") architectural datum grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.lineWidth = 1;
    const stepPx = 60 * tr.scale;
    if (stepPx >= 8) {
      ctx.beginPath();
      for (let x = tr.offsetX % stepPx; x < size; x += stepPx) {
        const rx = Math.round(x) + 0.5;
        ctx.moveTo(rx, 0);
        ctx.lineTo(rx, size);
      }
      for (let y = tr.offsetY % stepPx; y < size; y += stepPx) {
        const ry = Math.round(y) + 0.5;
        ctx.moveTo(0, ry);
        ctx.lineTo(size, ry);
      }
      ctx.stroke();
    }

    if (this.customSpec) {
      this.renderCustomImage(ctx, tr);
    } else if (this.shell && this.plan) {
      this.renderArchitecturalPlan(ctx, this.shell, this.plan, tr);
    }

    // Hover crosshair
    if (this.hoverCanvasPt) {
      ctx.save();
      ctx.strokeStyle = 'rgba(76, 201, 240, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(this.hoverCanvasPt.x, 0);
      ctx.lineTo(this.hoverCanvasPt.x, size);
      ctx.moveTo(0, this.hoverCanvasPt.y);
      ctx.lineTo(size, this.hoverCanvasPt.y);
      ctx.stroke();
      ctx.restore();
    }

    // Walker / Camera live marker + 64° FOV sightline cone
    const camPt = this.metersToCanvas(this.camXM, this.camZM, tr);
    const fx = -Math.sin(this.camYawRad);
    const fz = -Math.cos(this.camYawRad);
    const angle = Math.atan2(fz, fx);
    const coneRadius = Math.max(20, size * 0.14);
    const halfFov = (32 * Math.PI) / 180;

    ctx.save();
    const grad = ctx.createRadialGradient(camPt.x, camPt.y, 2, camPt.x, camPt.y, coneRadius);
    grad.addColorStop(0, 'rgba(229, 169, 60, 0.42)');
    grad.addColorStop(1, 'rgba(229, 169, 60, 0.02)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(camPt.x, camPt.y);
    ctx.arc(camPt.x, camPt.y, coneRadius, angle - halfFov, angle + halfFov);
    ctx.closePath();
    ctx.fill();

    // Sightline axis tick
    ctx.strokeStyle = 'rgba(229, 169, 60, 0.72)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(camPt.x, camPt.y);
    ctx.lineTo(camPt.x + Math.cos(angle) * 14, camPt.y + Math.sin(angle) * 14);
    ctx.stroke();

    // Position dot with dark obsidian collar
    ctx.fillStyle = '#0A0A09';
    ctx.beginPath();
    ctx.arc(camPt.x, camPt.y, 5.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#E5A93C';
    ctx.beginPath();
    ctx.arc(camPt.x, camPt.y, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private renderCustomImage(ctx: CanvasRenderingContext2D, tr: ViewportTransform): void {
    if (!this.customSpec) return;
    const drawW = tr.widthIn * tr.scale;
    const drawH = tr.heightIn * tr.scale;

    if (this.customImage) {
      ctx.save();
      ctx.globalAlpha = 0.84;
      ctx.drawImage(this.customImage, tr.offsetX, tr.offsetY, drawW, drawH);
      ctx.restore();
    }

    ctx.strokeStyle = 'rgba(76, 201, 240, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(tr.offsetX, tr.offsetY, drawW, drawH);

    // Origin datum marker
    const ox = tr.offsetX + this.customSpec.originU * drawW;
    const oy = tr.offsetY + this.customSpec.originV * drawH;
    ctx.strokeStyle = '#E5A93C';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ox - 6, oy);
    ctx.lineTo(ox + 6, oy);
    ctx.moveTo(ox, oy - 6);
    ctx.lineTo(ox, oy + 6);
    ctx.stroke();
  }

  private renderArchitecturalPlan(
    ctx: CanvasRenderingContext2D,
    shell: BasementShell,
    plan: FloorPlan,
    tr: ViewportTransform,
  ): void {
    const toX = (xIn: number) => tr.offsetX + xIn * tr.scale;
    const toY = (yIn: number) => tr.offsetY + yIn * tr.scale;

    // 1. Rooms filled softly by flooring category
    for (const room of plan.rooms) {
      if (room.polygon.length < 3) continue;
      ctx.fillStyle = FLOORING_FILL[room.flooring] ?? FLOORING_FILL.concrete;
      ctx.beginPath();
      ctx.moveTo(toX(room.polygon[0][0]), toY(room.polygon[0][1]));
      for (let i = 1; i < room.polygon.length; i += 1) {
        ctx.lineTo(toX(room.polygon[i][0]), toY(room.polygon[i][1]));
      }
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = 0.75;
      ctx.stroke();
    }

    // 2. Central Stairs
    const st = shell.stairs;
    if (st) {
      const sx = toX(st.x);
      const sy = toY(st.y);
      const sw = st.width * tr.scale;
      const sh = st.height * tr.scale;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.fillRect(sx, sy, sw, sh);
      ctx.strokeStyle = 'rgba(243, 242, 238, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx, sy, sw, sh);

      const treads = 9;
      ctx.beginPath();
      for (let i = 1; i < treads; i += 1) {
        const ty = sy + (sh * i) / treads;
        ctx.moveTo(sx, ty);
        ctx.lineTo(sx + sw, ty);
      }
      ctx.stroke();
    }

    // 3. Fireplace Hearth
    if (shell.fireplace) {
      const fp = shell.fireplace;
      ctx.fillStyle = 'rgba(229, 169, 60, 0.35)';
      ctx.strokeStyle = 'rgba(229, 169, 60, 0.8)';
      ctx.lineWidth = 1;
      const fw = fp.width * tr.scale;
      const fd = fp.depth * tr.scale;
      ctx.fillRect(toX(fp.x) - fw * 0.5, toY(fp.y) - fd * 0.5, fw, fd);
      ctx.strokeRect(toX(fp.x) - fw * 0.5, toY(fp.y) - fd * 0.5, fw, fd);
    }

    // 4. Perimeter Walls
    ctx.strokeStyle = 'rgba(243, 242, 238, 0.55)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (const pw of shell.perimeterWalls) {
      ctx.moveTo(toX(pw.x1), toY(pw.y1));
      ctx.lineTo(toX(pw.x2), toY(pw.y2));
    }
    ctx.stroke();

    // 5. Exterior Windows & Walkout Glass
    ctx.strokeStyle = '#4CC9F0';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (const eo of shell.exteriorOpenings) {
      const rad = (eo.rotationDeg * Math.PI) / 180;
      const half = eo.width * 0.5;
      const dx = Math.cos(rad) * half;
      const dy = Math.sin(rad) * half;
      ctx.moveTo(toX(eo.x - dx), toY(eo.y - dy));
      ctx.lineTo(toX(eo.x + dx), toY(eo.y + dy));
    }
    ctx.stroke();

    // 6. Interior Partition Walls
    ctx.strokeStyle = 'rgba(243, 242, 238, 0.88)';
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const w of plan.walls) {
      ctx.moveTo(toX(w.x1), toY(w.y1));
      ctx.lineTo(toX(w.x2), toY(w.y2));
    }
    ctx.stroke();

    // 7. Openings punched cleanly over partition walls
    ctx.strokeStyle = '#181817';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (const op of plan.openings) {
      const rad = (op.rotationDeg * Math.PI) / 180;
      const half = op.width * 0.45;
      const dx = Math.cos(rad) * half;
      const dy = Math.sin(rad) * half;
      ctx.moveTo(toX(op.x - dx), toY(op.y - dy));
      ctx.lineTo(toX(op.x + dx), toY(op.y + dy));
    }
    ctx.stroke();

    // 8. All 5 Structural Steel Lally Columns (emerald = encased, coral = exposed)
    for (const pole of shell.structuralPoles) {
      const encased = isPoleEncased(pole.x, pole.y, plan.walls, plan);
      const px = toX(pole.x);
      const py = toY(pole.y);
      ctx.fillStyle = '#0A0A09';
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = encased ? '#3DD68C' : '#F26D5B';
      ctx.beginPath();
      ctx.arc(px, py, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
