import { parseUploadedFloorPlanJson } from '../data';
import type { CustomImagePlanSpec, FloorPlan } from '../types';

const STORAGE_KEY = 'qfp.customUploadPrefs.v1';
const FT_TO_M = 0.3048;

export interface CustomUploadModalOptions {
  onLoadJsonPlan: (plan: FloorPlan) => void;
  onLoadCustomImage: (spec: CustomImagePlanSpec) => void;
}

interface SavedImagePrefs {
  realWidthMeters?: number;
  keyEnabled?: boolean;
  keyThreshold?: number;
  extrudeWalls?: boolean;
  wallHeightFt?: number;
  objectHeightFt?: number;
}

function loadPrefs(): SavedImagePrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SavedImagePrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePrefs(prefs: SavedImagePrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private-mode restrictions
  }
}

function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Custom Floorplan';
}

export class CustomUploadModal {
  private readonly backdrop: HTMLDivElement;
  private readonly dropzone: HTMLLabelElement;
  private readonly fileInput: HTMLInputElement;
  private readonly errorBox: HTMLDivElement;
  private readonly jsonCard: HTMLDivElement;
  private readonly imagePanel: HTMLDivElement;
  private readonly submitBtn: HTMLButtonElement;
  private readonly previewBox: HTMLDivElement;
  private readonly previewCanvas: HTMLCanvasElement;
  private readonly previewCtx: CanvasRenderingContext2D;
  private readonly previewHint: HTMLDivElement;
  private readonly planNameInput: HTMLInputElement;
  private readonly keyToggle: HTMLInputElement;
  private readonly swatchEl: HTMLDivElement;
  private readonly sampleBtn: HTMLButtonElement;
  private readonly threshRange: HTMLInputElement;
  private readonly threshVal: HTMLElement;
  private readonly widthInput: HTMLInputElement;
  private readonly scaleReadout: HTMLElement;
  private readonly extrudeToggle: HTMLInputElement;
  private readonly wallHeightInput: HTMLInputElement;
  private readonly objHeightInput: HTMLInputElement;
  private readonly jsonTitleEl: HTMLElement;
  private readonly jsonStatsEl: HTMLElement;

  private readonly onLoadJsonPlan: (plan: FloorPlan) => void;
  private readonly onLoadCustomImage: (spec: CustomImagePlanSpec) => void;

  private isOpen = false;
  private activeKind: 'none' | 'json' | 'image' = 'none';
  private pendingJsonPlan: FloorPlan | null = null;

  private imageUrl: string | null = null;
  private loadedImg: HTMLImageElement | null = null;
  private srcCanvas: HTMLCanvasElement | null = null;
  private srcCtx: CanvasRenderingContext2D | null = null;
  private naturalWidth = 0;
  private naturalHeight = 0;
  private originU = 0;
  private originV = 0;
  private keyEnabled = true;
  private keyColorRgb: [number, number, number] = [255, 255, 255];
  private keyThreshold = 0.35;
  private pickColorMode = false;

  constructor(container: HTMLElement, options: CustomUploadModalOptions) {
    this.onLoadJsonPlan = options.onLoadJsonPlan;
    this.onLoadCustomImage = options.onLoadCustomImage;

    const prefs = loadPrefs();
    this.keyEnabled = prefs.keyEnabled ?? true;
    this.keyThreshold = prefs.keyThreshold ?? 0.35;

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop';
    this.backdrop.setAttribute('aria-hidden', 'true');
    this.backdrop.innerHTML = `
      <div
        class="modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="custom-modal-title"
      >
        <div class="modal-header">
          <div class="modal-title-wrap">
            <span class="eyebrow">Custom Studio Loader</span>
            <h2 id="custom-modal-title" class="modal-title">Load Custom JSON or 2D Floorplan</h2>
          </div>
          <button
            type="button"
            class="btn btn-icon btn-ghost"
            data-action="close"
            aria-label="Close Custom Upload Dialog"
          >
            <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        <div class="modal-body">
          <label class="upload-dropzone" data-role="dropzone">
            <input
              type="file"
              data-role="file-input"
              accept=".json,application/json,image/png,image/jpeg,image/webp,image/svg+xml,image/*"
            />
            <svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="color: var(--amber); width: 22px; height: 22px;">
              <path d="M8 10.5V2.5M4.75 5.75L8 2.5l3.25 3.25" />
              <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
            </svg>
            <span class="upload-drop-title">Drop a Studio JSON or Floorplan Image — or Tap to Browse</span>
            <span class="upload-drop-sub">Instant full 3D mesh for Studio JSON, or AR chroma-key + 3D extrusion for any 2D image</span>
            <span class="upload-formats">
              <span class="format-tag">.JSON</span>
              <span class="format-tag">PNG</span>
              <span class="format-tag">JPG</span>
              <span class="format-tag">WEBP</span>
              <span class="format-tag">SVG</span>
            </span>
          </label>

          <div class="upload-error" data-role="error" hidden role="alert"></div>

          <!-- Studio JSON Validated Summary -->
          <div class="json-preview-card" data-role="json-card" hidden>
            <div class="drawer-section-head">
              <div>
                <p class="eyebrow" style="color: var(--emerald);">Validated Studio FloorPlan JSON</p>
                <h3 class="drawer-heading" data-role="json-title" style="margin-top: 4px;">Custom Plan</h3>
              </div>
              <span class="cal-badge" data-state="calibrated">Ready for 3D</span>
            </div>
            <div class="json-stats-grid" data-role="json-stats"></div>
          </div>

          <!-- 2D Floorplan Image Calibration & Chroma-Key Config -->
          <div class="image-config-panel" data-role="image-panel" hidden>
            <div class="field-group">
              <label class="field-label" for="custom-plan-name">
                <span>Plan Name</span>
                <span class="mono" style="color: var(--ink-muted);">Added to + Custom</span>
              </label>
              <input
                id="custom-plan-name"
                type="text"
                class="text-input"
                data-role="plan-name"
                placeholder="My Floorplan"
                maxlength="64"
              />
            </div>

            <div class="field-group">
              <div class="field-label">
                <span>Origin Datum Corner (<span style="color: var(--amber);">◈</span>)</span>
                <span class="mono" data-role="datum-uv" style="color: var(--amber);">U 0.00 · V 0.00</span>
              </div>
              <div class="datum-preview-box" data-role="preview-box">
                <canvas class="datum-preview-canvas" data-role="preview-canvas"></canvas>
                <div class="datum-preview-hint" data-role="preview-hint">
                  Tap the <span class="datum-glyph">◈</span> reference corner on your plan
                </div>
              </div>
            </div>

            <div class="config-grid-2">
              <!-- Chroma-Key Knockout -->
              <div class="drawer-section">
                <label class="toggle-row">
                  <span class="toggle-copy">
                    <span class="toggle-title">Background Chroma-Key</span>
                    <span class="toggle-desc">Knock out paper background so real floor shows through in AR</span>
                  </span>
                  <span class="switch">
                    <input type="checkbox" data-role="key-toggle" ${this.keyEnabled ? 'checked' : ''} />
                    <span class="switch-track"><span class="switch-thumb"></span></span>
                  </span>
                </label>

                <div class="chroma-row">
                  <div class="color-swatch" data-role="swatch" title="Keyed background color"></div>
                  <button type="button" class="btn" data-action="sample-color" style="flex: 1;">
                    <svg class="icon-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M11.5 2.5l2 2-6.5 6.5-3 1 1-3 6.5-6.5z" />
                      <path d="M9.5 4.5l2 2" />
                    </svg>
                    <span>Sample Color</span>
                  </button>
                </div>

                <div class="range-row">
                  <div class="field-label">
                    <span>Key Tolerance</span>
                    <span class="mono" data-role="thresh-val">${this.keyThreshold.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    class="range-input"
                    data-role="thresh-range"
                    min="0.05"
                    max="0.90"
                    step="0.01"
                    value="${this.keyThreshold.toFixed(2)}"
                  />
                </div>
              </div>

              <!-- Physical Scale & 3D Extrusion -->
              <div class="drawer-section">
                <div class="field-group">
                  <label class="field-label" for="custom-real-width">
                    <span>Real Image Width</span>
                    <span class="scale-readout" data-role="scale-readout">17.0 m (55.8 ft)</span>
                  </label>
                  <div class="inline-unit-field">
                    <input
                      id="custom-real-width"
                      type="number"
                      class="number-input mono"
                      data-role="width-input"
                      min="1"
                      max="120"
                      step="0.1"
                      value="${(prefs.realWidthMeters ?? 17).toString()}"
                    />
                    <span class="unit-tag">meters</span>
                  </div>
                </div>

                <label class="toggle-row">
                  <span class="toggle-copy">
                    <span class="toggle-title">3D Wall &amp; Furniture Extrusion</span>
                    <span class="toggle-desc">Detect dark walls and lift into shaded 3D massing</span>
                  </span>
                  <span class="switch">
                    <input type="checkbox" data-role="extrude-toggle" ${prefs.extrudeWalls ?? true ? 'checked' : ''} />
                    <span class="switch-track"><span class="switch-thumb"></span></span>
                  </span>
                </label>

                <div class="chroma-row">
                  <div class="field-group" style="flex: 1;">
                    <label class="field-label" for="custom-wall-h"><span>Wall Ht (ft)</span></label>
                    <input
                      id="custom-wall-h"
                      type="number"
                      class="number-input mono"
                      data-role="wall-height"
                      min="2"
                      max="20"
                      step="0.5"
                      value="${(prefs.wallHeightFt ?? 9).toString()}"
                    />
                  </div>
                  <div class="field-group" style="flex: 1;">
                    <label class="field-label" for="custom-obj-h"><span>Object Ht (ft)</span></label>
                    <input
                      id="custom-obj-h"
                      type="number"
                      class="number-input mono"
                      data-role="obj-height"
                      min="0.5"
                      max="10"
                      step="0.5"
                      value="${(prefs.objectHeightFt ?? 3).toString()}"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-action="close">Cancel</button>
          <button type="button" class="btn btn-ar" data-action="submit" disabled>
            Load Into 3D &amp; AR
          </button>
        </div>
      </div>
    `;

    container.appendChild(this.backdrop);

    this.dropzone = this.query('[data-role="dropzone"]');
    this.fileInput = this.query('[data-role="file-input"]');
    this.errorBox = this.query('[data-role="error"]');
    this.jsonCard = this.query('[data-role="json-card"]');
    this.jsonTitleEl = this.query('[data-role="json-title"]');
    this.jsonStatsEl = this.query('[data-role="json-stats"]');
    this.imagePanel = this.query('[data-role="image-panel"]');
    this.submitBtn = this.query('[data-action="submit"]');
    this.previewBox = this.query('[data-role="preview-box"]');
    this.previewCanvas = this.query('[data-role="preview-canvas"]');
    this.previewHint = this.query('[data-role="preview-hint"]');
    this.planNameInput = this.query('[data-role="plan-name"]');
    this.keyToggle = this.query('[data-role="key-toggle"]');
    this.swatchEl = this.query('[data-role="swatch"]');
    this.sampleBtn = this.query('[data-action="sample-color"]');
    this.threshRange = this.query('[data-role="thresh-range"]');
    this.threshVal = this.query('[data-role="thresh-val"]');
    this.widthInput = this.query('[data-role="width-input"]');
    this.scaleReadout = this.query('[data-role="scale-readout"]');
    this.extrudeToggle = this.query('[data-role="extrude-toggle"]');
    this.wallHeightInput = this.query('[data-role="wall-height"]');
    this.objHeightInput = this.query('[data-role="obj-height"]');

    const ctx = this.previewCanvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize CustomUploadModal 2D canvas context.');
    }
    this.previewCtx = ctx;

    this.bindEvents();
    this.updateSwatch();
    this.updateScaleReadout();
  }

  private query<T extends HTMLElement>(selector: string): T {
    const el = this.backdrop.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Missing CustomUploadModal element: ${selector}`);
    }
    return el;
  }

  public open(): void {
    this.isOpen = true;
    this.backdrop.classList.add('is-open');
    this.backdrop.setAttribute('aria-hidden', 'false');
    if (this.loadedImg) {
      requestAnimationFrame(() => this.drawPreview());
    }
  }

  public close(): void {
    this.isOpen = false;
    this.pickColorMode = false;
    this.syncSampleModeUi();
    this.backdrop.classList.remove('is-open');
    this.backdrop.setAttribute('aria-hidden', 'true');
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleWindowKeyDown);
    this.backdrop.remove();
  }

  private bindEvents(): void {
    this.backdrop.querySelectorAll('[data-action="close"]').forEach((btn) => {
      btn.addEventListener('click', () => this.close());
    });

    this.backdrop.addEventListener('click', (ev) => {
      if (ev.target === this.backdrop) {
        this.close();
      }
    });

    window.addEventListener('keydown', this.handleWindowKeyDown);

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        void this.handleFile(file);
      }
      this.fileInput.value = '';
    });

    const preventDrag = (ev: DragEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    this.dropzone.addEventListener('dragenter', (ev) => {
      preventDrag(ev);
      this.dropzone.classList.add('is-drag');
    });
    this.dropzone.addEventListener('dragover', (ev) => {
      preventDrag(ev);
      this.dropzone.classList.add('is-drag');
    });
    this.dropzone.addEventListener('dragleave', (ev) => {
      preventDrag(ev);
      this.dropzone.classList.remove('is-drag');
    });
    this.dropzone.addEventListener('drop', (ev) => {
      preventDrag(ev);
      this.dropzone.classList.remove('is-drag');
      const file = ev.dataTransfer?.files?.[0];
      if (file) {
        void this.handleFile(file);
      }
    });

    this.previewCanvas.addEventListener('click', (ev) => {
      if (!this.loadedImg || !this.srcCanvas || !this.srcCtx) return;
      const rect = this.previewCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const u = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));

      if (this.pickColorMode) {
        const px = Math.min(this.srcCanvas.width - 1, Math.floor(u * this.srcCanvas.width));
        const py = Math.min(this.srcCanvas.height - 1, Math.floor(v * this.srcCanvas.height));
        const pixel = this.srcCtx.getImageData(px, py, 1, 1).data;
        this.keyColorRgb = [pixel[0], pixel[1], pixel[2]];
        this.updateSwatch();
        this.pickColorMode = false;
        this.syncSampleModeUi();
        this.drawPreview();
      } else {
        this.originU = u;
        this.originV = v;
        this.updateDatumReadout();
        this.drawPreview();
      }
    });

    this.sampleBtn.addEventListener('click', () => {
      this.pickColorMode = !this.pickColorMode;
      this.syncSampleModeUi();
    });

    this.keyToggle.addEventListener('change', () => {
      this.keyEnabled = this.keyToggle.checked;
      this.persistPrefs();
      this.drawPreview();
    });

    this.threshRange.addEventListener('input', () => {
      const val = parseFloat(this.threshRange.value);
      this.keyThreshold = Number.isFinite(val) ? val : 0.35;
      this.threshVal.textContent = this.keyThreshold.toFixed(2);
      this.persistPrefs();
      this.drawPreview();
    });

    this.widthInput.addEventListener('input', () => {
      this.updateScaleReadout();
      this.persistPrefs();
    });

    this.extrudeToggle.addEventListener('change', () => this.persistPrefs());
    this.wallHeightInput.addEventListener('input', () => this.persistPrefs());
    this.objHeightInput.addEventListener('input', () => this.persistPrefs());

    this.submitBtn.addEventListener('click', () => this.handleSubmit());
  }

  private readonly handleWindowKeyDown = (ev: KeyboardEvent): void => {
    if (this.isOpen && ev.key === 'Escape') {
      ev.preventDefault();
      this.close();
    }
  };

  private showError(message: string | null): void {
    if (!message) {
      this.errorBox.hidden = true;
      this.errorBox.textContent = '';
    } else {
      this.errorBox.hidden = false;
      this.errorBox.textContent = message;
    }
  }

  private async handleFile(file: File): Promise<void> {
    this.showError(null);
    const lowerName = file.name.toLowerCase();
    const isJson =
      lowerName.endsWith('.json') ||
      file.type === 'application/json' ||
      file.type === 'text/json';

    if (isJson) {
      try {
        const text = await file.text();
        const parsed = parseUploadedFloorPlanJson(text);
        this.pendingJsonPlan = parsed;
        this.activeKind = 'json';
        this.imagePanel.hidden = true;
        this.jsonCard.hidden = false;
        this.renderJsonSummary(parsed);
        this.submitBtn.disabled = false;
        this.submitBtn.textContent = 'Load 3D Floorplan';
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid FloorPlan JSON file.';
        this.showError(msg);
      }
      return;
    }

    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|svg)$/i.test(lowerName)) {
      const reader = new FileReader();
      reader.onerror = () => this.showError('Could not read the selected image file.');
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : null;
        if (!dataUrl) {
          this.showError('Could not decode image data.');
          return;
        }
        const img = new Image();
        img.onerror = () => this.showError('Unsupported or corrupt image file.');
        img.onload = () => {
          this.loadedImg = img;
          this.imageUrl = dataUrl;
          this.naturalWidth = Math.max(1, img.naturalWidth || img.width || 1200);
          this.naturalHeight = Math.max(1, img.naturalHeight || img.height || 900);
          this.originU = 0;
          this.originV = 0;
          this.pendingJsonPlan = null;
          this.activeKind = 'image';

          const cap = 1600;
          const sc = Math.min(1, cap / Math.max(this.naturalWidth, this.naturalHeight));
          const sw = Math.max(1, Math.round(this.naturalWidth * sc));
          const sh = Math.max(1, Math.round(this.naturalHeight * sc));
          this.srcCanvas = document.createElement('canvas');
          this.srcCanvas.width = sw;
          this.srcCanvas.height = sh;
          this.srcCtx = this.srcCanvas.getContext('2d', { willReadFrequently: true });
          this.srcCtx?.drawImage(img, 0, 0, sw, sh);

          this.autoDetectKeyColor();
          this.planNameInput.value = stripExtension(file.name);
          this.jsonCard.hidden = true;
          this.imagePanel.hidden = false;
          this.submitBtn.disabled = false;
          this.submitBtn.textContent = 'Load Into 3D & AR';
          this.updateDatumReadout();
          this.updateScaleReadout();
          requestAnimationFrame(() => this.drawPreview());
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
      return;
    }

    this.showError('Please upload a Studio .json FloorPlan or a PNG, JPG, WebP, or SVG image.');
  }

  private renderJsonSummary(plan: FloorPlan): void {
    this.jsonTitleEl.textContent = plan.name;
    const totalSqFt = plan.rooms.reduce((sum, r) => sum + (r.areaSqFt || 0), 0);
    this.jsonStatsEl.innerHTML = `
      <div class="metric-tile">
        <span class="metric-tile-label">Rooms</span>
        <span class="metric-tile-val">${plan.rooms.length}</span>
      </div>
      <div class="metric-tile">
        <span class="metric-tile-label">Walls</span>
        <span class="metric-tile-val">${plan.walls.length}</span>
      </div>
      <div class="metric-tile">
        <span class="metric-tile-label">Fixtures</span>
        <span class="metric-tile-val">${plan.fixtures.length}</span>
      </div>
      <div class="metric-tile">
        <span class="metric-tile-label">Area</span>
        <span class="metric-tile-val">${Math.round(totalSqFt)} sf</span>
      </div>
    `;
  }

  private autoDetectKeyColor(): void {
    if (!this.srcCanvas) return;
    const n = 72;
    const aspect = this.naturalWidth / Math.max(1, this.naturalHeight);
    const dc = document.createElement('canvas');
    dc.width = n;
    dc.height = Math.max(1, Math.round(n / aspect));
    const ctx = dc.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(this.srcCanvas, 0, 0, dc.width, dc.height);
    const data = ctx.getImageData(0, 0, dc.width, dc.height).data;

    const hist = new Map<number, number>();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      hist.set(key, (hist.get(key) ?? 0) + 1);
    }

    let bestCount = -1;
    let bestKey = 0;
    for (const [key, count] of hist) {
      if (count > bestCount) {
        bestCount = count;
        bestKey = key;
      }
    }
    if (bestCount > 0) {
      this.keyColorRgb = [
        (((bestKey >> 10) & 31) << 3) + 4,
        (((bestKey >> 5) & 31) << 3) + 4,
        ((bestKey & 31) << 3) + 4,
      ];
      this.updateSwatch();
    }
  }

  private updateSwatch(): void {
    const [r, g, b] = this.keyColorRgb;
    this.swatchEl.style.background = `rgb(${r}, ${g}, ${b})`;
  }

  private syncSampleModeUi(): void {
    this.previewBox.classList.toggle('is-picking', this.pickColorMode);
    this.sampleBtn.classList.toggle('btn-toggle', true);
    this.sampleBtn.classList.toggle('is-active', this.pickColorMode);
    this.previewHint.innerHTML = this.pickColorMode
      ? 'Tap any <strong>background</strong> pixel on the plan to sample color'
      : 'Tap the <span class="datum-glyph">◈</span> reference corner on your plan';
  }

  private updateDatumReadout(): void {
    const el = this.backdrop.querySelector<HTMLElement>('[data-role="datum-uv"]');
    if (el) {
      el.textContent = `U ${this.originU.toFixed(2)} · V ${this.originV.toFixed(2)}`;
    }
  }

  private updateScaleReadout(): void {
    const w = parseFloat(this.widthInput.value);
    const safeW = Number.isFinite(w) && w > 0 ? w : 17;
    const ft = safeW / FT_TO_M;
    if (this.naturalWidth > 0 && this.naturalHeight > 0) {
      const hM = safeW / (this.naturalWidth / this.naturalHeight);
      this.scaleReadout.textContent = `${safeW.toFixed(1)}×${hM.toFixed(1)} m (${ft.toFixed(1)} ft wide)`;
    } else {
      this.scaleReadout.textContent = `${safeW.toFixed(1)} m (${ft.toFixed(1)} ft)`;
    }
  }

  private drawPreview(): void {
    if (!this.loadedImg || !this.srcCanvas) return;
    const aspect = this.naturalWidth / Math.max(1, this.naturalHeight);
    const drawW = Math.min(720, Math.max(320, this.previewBox.clientWidth || 680));
    const drawH = Math.max(120, Math.min(340, Math.round(drawW / aspect)));
    const fittedW = Math.round(drawH * aspect);

    this.previewCanvas.width = fittedW;
    this.previewCanvas.height = drawH;

    const ctx = this.previewCtx;
    // Draw subtle dark architectural checkerboard so chroma-keyed pixels are unmistakable
    const cell = 10;
    for (let y = 0; y < drawH; y += cell) {
      for (let x = 0; x < fittedW; x += cell) {
        ctx.fillStyle = ((x / cell + y / cell) & 1) === 0 ? '#111110' : '#181816';
        ctx.fillRect(x, y, cell, cell);
      }
    }

    if (this.keyEnabled) {
      const tmp = document.createElement('canvas');
      tmp.width = fittedW;
      tmp.height = drawH;
      const tctx = tmp.getContext('2d');
      if (tctx) {
        tctx.drawImage(this.srcCanvas, 0, 0, fittedW, drawH);
        const imgData = tctx.getImageData(0, 0, fittedW, drawH);
        const d = imgData.data;
        const kr = this.keyColorRgb[0] / 255;
        const kg = this.keyColorRgb[1] / 255;
        const kb = this.keyColorRgb[2] / 255;
        const thresh = this.keyThreshold;
        const soft = 0.06;

        for (let i = 0; i < d.length; i += 4) {
          const dr = d[i] / 255 - kr;
          const dg = d[i + 1] / 255 - kg;
          const db = d[i + 2] / 255 - kb;
          const dist = Math.sqrt(dr * dr + dg * dg + db * db);
          if (dist < thresh) {
            d[i + 3] = Math.round(d[i + 3] * 0.1);
          } else if (dist < thresh + soft) {
            const t = (dist - thresh) / soft;
            d[i + 3] = Math.round(d[i + 3] * (0.1 + 0.9 * t));
          }
        }
        tctx.putImageData(imgData, 0, 0);
        ctx.drawImage(tmp, 0, 0);
      }
    } else {
      ctx.drawImage(this.srcCanvas, 0, 0, fittedW, drawH);
    }

    // Draw precision amber Origin Datum reticle
    const ox = this.originU * fittedW;
    const oy = this.originV * drawH;
    ctx.save();
    ctx.strokeStyle = 'rgba(229, 169, 60, 0.35)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox, drawH);
    ctx.moveTo(0, oy);
    ctx.lineTo(fittedW, oy);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.strokeStyle = '#E5A93C';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox - 14, oy);
    ctx.lineTo(ox + 14, oy);
    ctx.moveTo(ox, oy - 14);
    ctx.lineTo(ox, oy + 14);
    ctx.stroke();

    ctx.fillStyle = 'rgba(229, 169, 60, 0.22)';
    ctx.beginPath();
    ctx.arc(ox, oy, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private persistPrefs(): void {
    const w = parseFloat(this.widthInput.value);
    const wh = parseFloat(this.wallHeightInput.value);
    const oh = parseFloat(this.objHeightInput.value);
    savePrefs({
      realWidthMeters: Number.isFinite(w) && w > 0 ? w : 17,
      keyEnabled: this.keyEnabled,
      keyThreshold: this.keyThreshold,
      extrudeWalls: this.extrudeToggle.checked,
      wallHeightFt: Number.isFinite(wh) && wh > 0 ? wh : 9,
      objectHeightFt: Number.isFinite(oh) && oh > 0 ? oh : 3,
    });
  }

  private handleSubmit(): void {
    if (this.activeKind === 'json' && this.pendingJsonPlan) {
      const plan = this.pendingJsonPlan;
      this.close();
      this.onLoadJsonPlan(plan);
      return;
    }

    if (this.activeKind === 'image' && this.imageUrl && this.naturalWidth > 0) {
      const realWidth = parseFloat(this.widthInput.value);
      const wallFt = parseFloat(this.wallHeightInput.value);
      const objFt = parseFloat(this.objHeightInput.value);

      const spec: CustomImagePlanSpec = {
        id: `custom-img-${Date.now().toString(36)}`,
        name: this.planNameInput.value.trim() || 'Custom 2D Plan',
        imageUrl: this.imageUrl,
        naturalWidth: this.naturalWidth,
        naturalHeight: this.naturalHeight,
        originU: this.originU,
        originV: this.originV,
        realWidthMeters: Number.isFinite(realWidth) && realWidth > 0 ? realWidth : 17,
        keyEnabled: this.keyEnabled,
        keyColorRgb: [...this.keyColorRgb],
        keyThreshold: this.keyThreshold,
        extrudeWalls: this.extrudeToggle.checked,
        wallHeightMeters: (Number.isFinite(wallFt) && wallFt > 0 ? wallFt : 9) * FT_TO_M,
        objectHeightMeters: (Number.isFinite(objFt) && objFt > 0 ? objFt : 3) * FT_TO_M,
      };
      this.persistPrefs();
      this.close();
      this.onLoadCustomImage(spec);
    }
  }
}
