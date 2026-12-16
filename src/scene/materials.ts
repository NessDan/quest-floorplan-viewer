import * as THREE from 'three';
import type { FlooringMaterial } from '../types';

/**
 * True 1:1 Meter World Scale for WebXR & Desktop:
 * Canonical plan coordinates are in INCHES (+X East, +Y South, +Z Up from concrete slab).
 * Three.js world space is in METERS:
 *   worldX = x_in * INCH_TO_M  (East)
 *   worldY = z_in * INCH_TO_M  (Up from slab)
 *   worldZ = y_in * INCH_TO_M  (South)
 */
export const INCH_TO_M = 0.0254;
export const M_TO_INCH = 1 / INCH_TO_M;
/** Exact 5'8" (68") standing eye height in meters */
export const WALKER_EYE_M = 68 * INCH_TO_M;

export function inToM(inches: number): number {
  return inches * INCH_TO_M;
}

export function mToIn(meters: number): number {
  return meters * M_TO_INCH;
}

export function formatFeetInches(inches: number): string {
  const neg = inches < 0;
  const abs = Math.abs(inches);
  let feet = Math.floor(abs / 12);
  let rem = Math.round((abs - feet * 12) * 2) / 2;
  if (rem >= 12) {
    feet += 1;
    rem -= 12;
  }
  const wholeIn = Math.floor(rem);
  const hasHalf = Math.abs(rem - wholeIn - 0.5) < 0.05;
  const inchStr = hasHalf ? `${wholeIn}.5` : `${wholeIn}`;
  return `${neg ? '-' : ''}${feet}'-${inchStr}"`;
}

export interface MaterialOpacityRecord {
  material: THREE.Material;
  baseOpacity: number;
  baseTransparent: boolean;
  baseDepthWrite: boolean;
  category:
    | 'floor'
    | 'wall'
    | 'exterior'
    | 'furniture'
    | 'glass'
    | 'structural'
    | 'mep'
    | 'ceiling'
    | 'blueprint'
    | 'xray';
}

export interface SceneMaterialLibrary {
  floor: Record<FlooringMaterial, THREE.MeshStandardMaterial>;
  perimeterDrywall: THREE.MeshStandardMaterial;
  interiorDrywall: THREE.MeshStandardMaterial;
  acousticDrywall: THREE.MeshStandardMaterial;
  cutawayCap: THREE.MeshStandardMaterial;
  baseboard: THREE.MeshStandardMaterial;
  ceilingDrywall: THREE.MeshStandardMaterial;
  soffitDrywall: THREE.MeshStandardMaterial;
  recessedTrim: THREE.MeshStandardMaterial;
  recessedGlow: THREE.MeshStandardMaterial;
  skylightFrame: THREE.MeshStandardMaterial;
  skylightGlow: THREE.MeshStandardMaterial;
  steelBeam: THREE.MeshStandardMaterial;
  galvanizedMetal: THREE.MeshStandardMaterial;
  safetyPole: THREE.MeshStandardMaterial;
  poleBlack: THREE.MeshStandardMaterial;
  poleEncased: THREE.MeshStandardMaterial;
  stoneFireplace: THREE.MeshStandardMaterial;
  mantelWood: THREE.MeshStandardMaterial;
  fireboxDark: THREE.MeshStandardMaterial;
  emberGlow: THREE.MeshStandardMaterial;
  underStairDoor: THREE.MeshStandardMaterial;
  interiorDoor: THREE.MeshStandardMaterial;
  barnDoorWood: THREE.MeshStandardMaterial;
  barnTrackBlack: THREE.MeshStandardMaterial;
  frenchDoorFrame: THREE.MeshStandardMaterial;
  doorHardware: THREE.MeshStandardMaterial;
  brassHardware: THREE.MeshStandardMaterial;
  chromeHardware: THREE.MeshStandardMaterial;
  woodTread: THREE.MeshStandardMaterial;
  ironBaluster: THREE.MeshStandardMaterial;
  windowFrame: THREE.MeshStandardMaterial;
  windowGlass: THREE.MeshPhysicalMaterial;
  showerGlass: THREE.MeshPhysicalMaterial;
  frenchGlass: THREE.MeshPhysicalMaterial;
  vanityMirror: THREE.MeshStandardMaterial;
  ledBacklight: THREE.MeshStandardMaterial;
  underCabinetGlow: THREE.MeshStandardMaterial;
  applianceSteel: THREE.MeshStandardMaterial;
  applianceWhite: THREE.MeshStandardMaterial;
  applianceDark: THREE.MeshStandardMaterial;
  counterQuartz: THREE.MeshStandardMaterial;
  cabinetLight: THREE.MeshStandardMaterial;
  cabinetRecess: THREE.MeshStandardMaterial;
  cabinetIsland: THREE.MeshStandardMaterial;
  sofaFabric: THREE.MeshStandardMaterial;
  cushionAccent: THREE.MeshStandardMaterial;
  cushionCream: THREE.MeshStandardMaterial;
  bedHeadboard: THREE.MeshStandardMaterial;
  bedLinen: THREE.MeshStandardMaterial;
  bedThrow: THREE.MeshStandardMaterial;
  warmOak: THREE.MeshStandardMaterial;
  walnutWood: THREE.MeshStandardMaterial;
  porcelain: THREE.MeshStandardMaterial;
  screenDark: THREE.MeshStandardMaterial;
  screenGlass: THREE.MeshPhysicalMaterial;
  pantryShelf: THREE.MeshStandardMaterial;
  breakerPanel: THREE.MeshStandardMaterial;
  subpanelBox: THREE.MeshStandardMaterial;
  conduitCyan: THREE.MeshStandardMaterial;
  ervHousing: THREE.MeshStandardMaterial;
  roughInRed: THREE.MeshStandardMaterial;
  waterShutoffBrass: THREE.MeshStandardMaterial;
  sumpLid: THREE.MeshStandardMaterial;
  doorSwingArc: THREE.LineBasicMaterial;
  // Blueprint mode materials
  blueprintFloorTape: THREE.MeshBasicMaterial;
  blueprintPerimeterTape: THREE.MeshBasicMaterial;
  blueprintGlassWall: THREE.MeshPhysicalMaterial;
  blueprintSwingArc: THREE.LineBasicMaterial;
  // X-Ray structural & MEP highlight materials
  xrayPoleEncased: THREE.MeshStandardMaterial;
  xrayPoleExposed: THREE.MeshStandardMaterial;
  xrayBeamSolid: THREE.MeshStandardMaterial;
  xrayHvacSolid: THREE.MeshStandardMaterial;
  xrayErvZone: THREE.MeshBasicMaterial;
  xrayErvEdge: THREE.LineBasicMaterial;
  xrayNecZone: THREE.MeshBasicMaterial;
  xrayNecEdge: THREE.LineBasicMaterial;
  // Book spine accents for bookcases
  bookAccentA: THREE.MeshStandardMaterial;
  bookAccentB: THREE.MeshStandardMaterial;
  bookAccentC: THREE.MeshStandardMaterial;
  records: MaterialOpacityRecord[];
  dispose: () => void;
}

interface SharedTexturePack {
  carpetMap: THREE.CanvasTexture;
  carpetBump: THREE.CanvasTexture;
  carpetRough: THREE.CanvasTexture;
  laminateMap: THREE.CanvasTexture;
  laminateBump: THREE.CanvasTexture;
  laminateRough: THREE.CanvasTexture;
  tileMap: THREE.CanvasTexture;
  tileBump: THREE.CanvasTexture;
  tileRough: THREE.CanvasTexture;
  concreteMap: THREE.CanvasTexture;
  concreteBump: THREE.CanvasTexture;
  concreteRough: THREE.CanvasTexture;
  drywallBump: THREE.CanvasTexture;
  stoneMap: THREE.CanvasTexture;
  stoneBump: THREE.CanvasTexture;
  stoneRough: THREE.CanvasTexture;
  quartzMap: THREE.CanvasTexture;
  quartzRough: THREE.CanvasTexture;
  steelMap: THREE.CanvasTexture;
  steelRough: THREE.CanvasTexture;
  galvMap: THREE.CanvasTexture;
  galvBump: THREE.CanvasTexture;
  galvRough: THREE.CanvasTexture;
  safetyStripeMap: THREE.CanvasTexture;
  oakWoodMap: THREE.CanvasTexture;
  oakWoodBump: THREE.CanvasTexture;
  walnutMap: THREE.CanvasTexture;
  walnutBump: THREE.CanvasTexture;
  fabricMap: THREE.CanvasTexture;
  fabricBump: THREE.CanvasTexture;
  lawnMap: THREE.CanvasTexture;
  lawnBump: THREE.CanvasTexture;
  patioMap: THREE.CanvasTexture;
  patioBump: THREE.CanvasTexture;
  all: THREE.Texture[];
}

let sharedTextures: SharedTexturePack | null = null;

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for procedural PBR texture');
  }
  return [canvas, ctx];
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeTex(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  isColor: boolean,
  maxAniso: number,
  list: THREE.Texture[],
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.min(16, Math.max(1, maxAniso));
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  list.push(tex);
  return tex;
}

function buildCarpetTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(1101);

  ctx.fillStyle = '#c8bfb0';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#ebebe8';
  rctx.fillRect(0, 0, size, size);

  // Soft low-frequency pile clouds
  for (let i = 0; i < 160; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rad = 24 + rand() * 58;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(230,222,208,0.08)' : 'rgba(130,120,104,0.08)';
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Woven Berber heather oat-taupe loop tufts
  const palette = ['#d6cec0', '#c7beb0', '#bcb2a2', '#d0c8ba', '#b3a898', '#ddd5c8'];
  for (let y = 0; y < size; y += 4) {
    const rowShift = (y % 8) === 0 ? 0 : 2;
    for (let x = 0; x < size; x += 4) {
      const n = rand();
      ctx.fillStyle = palette[Math.floor(n * palette.length)];
      ctx.fillRect((x + rowShift) % size, y, 3, 3);

      // Fine warm fleck
      if (n > 0.86) {
        ctx.fillStyle = 'rgba(116,105,90,0.45)';
        ctx.fillRect((x + rowShift + 1) % size, y + 1, 2, 2);
      }

      const shade = Math.floor(88 + n * 86);
      bctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      bctx.fillRect((x + rowShift) % size, y, 3, 3);

      const rough = Math.floor(225 + n * 28);
      rctx.fillStyle = `rgb(${rough},${rough},${rough})`;
      rctx.fillRect((x + rowShift) % size, y, 4, 4);
    }
  }

  // Subtle horizontal Berber loop rows
  ctx.fillStyle = 'rgba(92,84,72,0.07)';
  bctx.fillStyle = 'rgba(40,40,40,0.22)';
  for (let y = 0; y < size; y += 8) {
    ctx.fillRect(0, y, size, 1);
    bctx.fillRect(0, y, size, 1);
  }

  // Repeat ~1.15x per meter (~0.87m physical repeat)
  return {
    carpetMap: makeTex(c, 1.15, 1.15, true, maxAniso, list),
    carpetBump: makeTex(b, 1.15, 1.15, false, maxAniso, list),
    carpetRough: makeTex(r, 1.15, 1.15, false, maxAniso, list),
  };
}

function buildLaminateTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 1024;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(2202);

  const plankRows = 8;
  const rowH = size / plankRows;
  const tones = [
    [186, 148, 104],
    [176, 138, 95],
    [194, 158, 114],
    [168, 131, 88],
    [182, 145, 102],
    [190, 153, 109],
  ];

  bctx.fillStyle = '#9a9a9a';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#686868';
  rctx.fillRect(0, 0, size, size);

  for (let row = 0; row < plankRows; row++) {
    const y0 = row * rowH;
    const jointX = Math.floor(((row * 373 + 137) % 720) + 128);
    const segments: [number, number][] = [
      [0, jointX],
      [jointX, size],
    ];

    for (const [x0, x1] of segments) {
      const tone = tones[Math.floor(rand() * tones.length)];
      const shift = Math.floor((rand() - 0.5) * 16);
      const baseR = tone[0] + shift;
      const baseG = tone[1] + shift;
      const baseB = tone[2] + shift;

      // Subtle end-to-end tonal gradient along each oak plank
      const grad = ctx.createLinearGradient(x0, y0, x1, y0);
      grad.addColorStop(0, `rgb(${baseR - 4},${baseG - 4},${baseB - 3})`);
      grad.addColorStop(0.5, `rgb(${baseR + 5},${baseG + 4},${baseB + 2})`);
      grad.addColorStop(1, `rgb(${baseR - 3},${baseG - 3},${baseB - 2})`);
      ctx.fillStyle = grad;
      ctx.fillRect(x0, y0, x1 - x0, rowH);

      // Plank roughness subtle variation (satin sheen 0.34..0.46)
      const rv = Math.floor(88 + rand() * 28);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(x0, y0, x1 - x0, rowH);

      // Cathedral European white oak grain fibers
      for (let g = 0; g < 34; g++) {
        const gy = y0 + 3 + rand() * (rowH - 6);
        const dark = rand() > 0.38;
        ctx.strokeStyle = dark
          ? `rgba(88,58,30,${0.09 + rand() * 0.14})`
          : `rgba(238,214,176,${0.08 + rand() * 0.11})`;
        ctx.lineWidth = 0.8 + rand() * 1.9;
        ctx.beginPath();
        ctx.moveTo(x0, gy);
        const ctrlX = x0 + (x1 - x0) * (0.25 + rand() * 0.5);
        const wave = (rand() - 0.5) * 12;
        ctx.quadraticCurveTo(ctrlX, gy + wave, x1, gy + (rand() - 0.5) * 5);
        ctx.stroke();

        // Matching fine wood pore bump
        if (dark && g % 2 === 0) {
          bctx.strokeStyle = 'rgba(110,110,110,0.35)';
          bctx.lineWidth = 1;
          bctx.beginPath();
          bctx.moveTo(x0, gy);
          bctx.quadraticCurveTo(ctrlX, gy + wave, x1, gy + (rand() - 0.5) * 4);
          bctx.stroke();
        }
      }

      // Occasional tight oak pin-knot
      if (rand() > 0.62 && x1 - x0 > 180) {
        const kx = x0 + 40 + rand() * (x1 - x0 - 80);
        const ky = y0 + 20 + rand() * (rowH - 40);
        const kr = 4 + rand() * 5;
        ctx.fillStyle = 'rgba(84,54,28,0.36)';
        ctx.beginPath();
        ctx.ellipse(kx, ky, kr * 2.1, kr, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Micro-bevel plank seams (matte dark groove in albedo, depressed in bump, rough in roughness)
    ctx.fillStyle = 'rgba(58, 38, 20, 0.62)';
    ctx.fillRect(0, y0, size, 2.5);
    ctx.fillRect(jointX, y0, 2.5, rowH);
    ctx.fillStyle = 'rgba(245, 224, 188, 0.16)';
    ctx.fillRect(0, y0 + 2.5, size, 1.5);

    bctx.fillStyle = '#242424';
    bctx.fillRect(0, y0, size, 3.5);
    bctx.fillRect(jointX, y0, 3.5, rowH);

    rctx.fillStyle = '#dcdcdc';
    rctx.fillRect(0, y0, size, 4);
    rctx.fillRect(jointX, y0, 4, rowH);
  }

  // Repeat ~0.72x per meter (~1.38m tile => ~17cm wide planks)
  return {
    laminateMap: makeTex(c, 0.72, 0.72, true, maxAniso, list),
    laminateBump: makeTex(b, 0.72, 0.72, false, maxAniso, list),
    laminateRough: makeTex(r, 0.72, 0.72, false, maxAniso, list),
  };
}

function buildTileTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(3303);

  // Warm architectural sanded grout bed
  ctx.fillStyle = '#b4afa4';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#303030';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#e5e5e5';
  rctx.fillRect(0, 0, size, size);

  const cols = 2;
  const rows = 4;
  const tw = size / cols;
  const th = size / rows;
  const grout = 4;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const offset = (row % 2) * (tw * 0.5);
      for (let wrap = -1; wrap <= 1; wrap++) {
        const x = col * tw + offset + wrap * size;
        if (x + tw < 0 || x > size) continue;
        const y = row * th;
        const v = 228 + Math.floor((rand() - 0.5) * 10);

        ctx.fillStyle = `rgb(${v},${v - 2},${v - 7})`;
        ctx.fillRect(x + grout, y + grout, tw - grout * 2, th - grout * 2);

        bctx.fillStyle = '#d4d4d4';
        bctx.fillRect(x + grout, y + grout, tw - grout * 2, th - grout * 2);

        const rv = Math.floor(64 + rand() * 20);
        rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
        rctx.fillRect(x + grout, y + grout, tw - grout * 2, th - grout * 2);

        // Soft limestone travertine veins & mineral flecks
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + grout, y + grout, tw - grout * 2, th - grout * 2);
        ctx.clip();

        for (let k = 0; k < 5; k++) {
          ctx.strokeStyle = 'rgba(155, 148, 136, 0.13)';
          ctx.lineWidth = 2 + rand() * 5;
          ctx.beginPath();
          const vy = y + rand() * th;
          ctx.moveTo(x, vy);
          ctx.quadraticCurveTo(x + tw * 0.5, vy + (rand() - 0.5) * 24, x + tw, vy + (rand() - 0.5) * 14);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(128, 122, 112, 0.09)';
        for (let f = 0; f < 22; f++) {
          ctx.fillRect(
            x + grout + rand() * (tw - grout * 2),
            y + grout + rand() * (th - grout * 2),
            2 + rand() * 7,
            1 + rand() * 4,
          );
        }
        // Micro-highlight bevel on top-left tile edge
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillRect(x + grout, y + grout, tw - grout * 2, 1.5);
        ctx.restore();
      }
    }
  }

  // ~0.85x per meter => ~12"x24" large-format porcelain tiles
  return {
    tileMap: makeTex(c, 0.85, 0.85, true, maxAniso, list),
    tileBump: makeTex(b, 0.85, 0.85, false, maxAniso, list),
    tileRough: makeTex(r, 0.85, 0.85, false, maxAniso, list),
  };
}

function buildConcreteTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(4404);

  ctx.fillStyle = '#8b8e92';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#868686';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#606060';
  rctx.fillRect(0, 0, size, size);

  // Smooth troweled satin epoxy mottling
  for (let i = 0; i < 280; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rad = 16 + rand() * 64;
    const bright = rand() > 0.5;
    ctx.fillStyle = bright ? 'rgba(255,255,255,0.032)' : 'rgba(34,36,40,0.035)';
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();

    rctx.fillStyle = bright ? 'rgba(72,72,72,0.18)' : 'rgba(128,128,128,0.18)';
    rctx.beginPath();
    rctx.arc(x, y, rad, 0, Math.PI * 2);
    rctx.fill();
  }

  // Fine epoxy micro-specks
  for (let i = 0; i < 600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(235,238,242,0.12)' : 'rgba(54,56,60,0.12)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Architectural saw-cut expansion joints every ~3m
  ctx.strokeStyle = 'rgba(42, 44, 48, 0.36)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 256);
  ctx.lineTo(size, 256);
  ctx.moveTo(256, 0);
  ctx.lineTo(256, size);
  ctx.stroke();

  bctx.strokeStyle = '#2e2e2e';
  bctx.lineWidth = 3;
  bctx.beginPath();
  bctx.moveTo(0, 256);
  bctx.lineTo(size, 256);
  bctx.moveTo(256, 0);
  bctx.lineTo(256, size);
  bctx.stroke();

  rctx.strokeStyle = '#dcdcdc';
  rctx.lineWidth = 4;
  rctx.beginPath();
  rctx.moveTo(0, 256);
  rctx.lineTo(size, 256);
  rctx.moveTo(256, 0);
  rctx.lineTo(256, size);
  rctx.stroke();

  return {
    concreteMap: makeTex(c, 0.33, 0.33, true, maxAniso, list),
    concreteBump: makeTex(b, 0.33, 0.33, false, maxAniso, list),
    concreteRough: makeTex(r, 0.33, 0.33, false, maxAniso, list),
  };
}

function buildDrywallBump(maxAniso: number, list: THREE.Texture[]): THREE.CanvasTexture {
  const size = 256;
  const [b, bctx] = makeCanvas(size, size);
  const rand = seededRandom(501);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 4000; i++) {
    const v = 114 + Math.floor(rand() * 28);
    bctx.fillStyle = `rgb(${v},${v},${v})`;
    bctx.fillRect(rand() * size, rand() * size, 2, 2);
  }
  return makeTex(b, 2.0, 2.0, false, maxAniso, list);
}

function buildStackedStoneTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(5505);

  ctx.fillStyle = '#474541';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#1d1d1d';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#dcdcdc';
  rctx.fillRect(0, 0, size, size);

  const courses = 18;
  const ch = size / courses;
  const palette = [
    [156, 152, 145],
    [134, 131, 124],
    [172, 168, 160],
    [118, 116, 110],
    [148, 144, 138],
    [164, 158, 148],
    [126, 124, 119],
  ];

  for (let row = 0; row < courses; row++) {
    const y = row * ch;
    let x = -((row * 61) % 88);
    while (x < size) {
      const w = 48 + Math.floor(rand() * 94);
      const tone = palette[Math.floor(rand() * palette.length)];
      const j = Math.floor((rand() - 0.5) * 18);
      const cr = Math.max(68, Math.min(206, tone[0] + j));
      const cg = Math.max(68, Math.min(206, tone[1] + j));
      const cb = Math.max(68, Math.min(206, tone[2] + j));

      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.fillRect(x + 1.5, y + 1.5, w - 3, ch - 3);

      // Stone cleft mineral layers & crisp shadow bevel
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(x + 2, y + 2, w - 4, 2.5);
      ctx.fillStyle = 'rgba(28,26,23,0.25)';
      ctx.fillRect(x + 2, y + ch - 4.5, w - 4, 3);

      for (let s = 0; s < 3; s++) {
        ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(40,38,34,0.08)';
        ctx.fillRect(x + 3, y + 5 + rand() * (ch - 10), w - 6, 1.5);
      }

      const hv = 105 + Math.floor(rand() * 130);
      bctx.fillStyle = `rgb(${hv},${hv},${hv})`;
      bctx.fillRect(x + 2, y + 2, w - 4, ch - 4);

      const rv = 185 + Math.floor(rand() * 55);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(x + 2, y + 2, w - 4, ch - 4);

      x += w;
    }
  }

  return {
    stoneMap: makeTex(c, 1.5, 2.2, true, maxAniso, list),
    stoneBump: makeTex(b, 1.5, 2.2, false, maxAniso, list),
    stoneRough: makeTex(r, 1.5, 2.2, false, maxAniso, list),
  };
}

function buildQuartzTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(6101);

  ctx.fillStyle = '#f5f3ee';
  ctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#2d2d2d';
  rctx.fillRect(0, 0, size, size);

  // Subtle Calacatta / Taj Mahal warm-taupe quartz veining
  for (let v = 0; v < 18; v++) {
    ctx.strokeStyle = v % 3 === 0 ? 'rgba(176, 158, 132, 0.17)' : 'rgba(162, 158, 152, 0.14)';
    ctx.lineWidth = 1.2 + rand() * 4.5;
    ctx.beginPath();
    let vx = rand() * size;
    let vy = 0;
    ctx.moveTo(vx, vy);
    for (let step = 1; step <= 6; step++) {
      vx += (rand() - 0.35) * 90;
      vy = (step / 6) * size;
      ctx.lineTo(vx, vy);
    }
    ctx.stroke();
  }

  // Micro crystalline shimmer variation
  for (let i = 0; i < 400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(x, y, 2, 2);
  }

  return {
    quartzMap: makeTex(c, 1.2, 1.2, true, maxAniso, list),
    quartzRough: makeTex(r, 1.2, 1.2, false, maxAniso, list),
  };
}

function buildBrushedSteelTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(6202);

  ctx.fillStyle = '#c8ccd0';
  ctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#444444';
  rctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y++) {
    const d = Math.floor((rand() - 0.5) * 18);
    ctx.fillStyle = `rgb(${200 + d},${204 + d},${208 + d})`;
    ctx.fillRect(0, y, size, 1);

    const rv = 54 + Math.floor(rand() * 26);
    rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
    rctx.fillRect(0, y, size, 1);
  }

  return {
    steelMap: makeTex(c, 1, 1, true, maxAniso, list),
    steelRough: makeTex(r, 1, 1, false, maxAniso, list),
  };
}

function buildGalvanizedTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const [r, rctx] = makeCanvas(size, size);
  const rand = seededRandom(6606);

  ctx.fillStyle = '#b0b7be';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#585858';
  rctx.fillRect(0, 0, size, size);

  // Zinc crystalline spangle
  for (let i = 0; i < 280; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 12 + rand() * 34;
    const h = 10 + rand() * 28;
    const v = 162 + Math.floor(rand() * 44);
    ctx.fillStyle = `rgba(${v},${v + 3},${v + 7},0.34)`;
    ctx.fillRect(x, y, w, h);

    const rv = 60 + Math.floor(rand() * 48);
    rctx.fillStyle = `rgba(${rv},${rv},${rv},0.45)`;
    rctx.fillRect(x, y, w, h);
  }

  // Ribbed HVAC duct cross-break creases and standing seams
  ctx.strokeStyle = 'rgba(58, 65, 72, 0.42)';
  ctx.lineWidth = 3;
  ctx.strokeRect(3, 3, size - 6, size - 6);
  ctx.beginPath();
  ctx.moveTo(4, 4);
  ctx.lineTo(size - 4, size - 4);
  ctx.moveTo(size - 4, 4);
  ctx.lineTo(4, size - 4);
  ctx.stroke();

  bctx.strokeStyle = '#d4d4d4';
  bctx.lineWidth = 4;
  bctx.beginPath();
  bctx.moveTo(4, 4);
  bctx.lineTo(size - 4, size - 4);
  bctx.moveTo(size - 4, 4);
  bctx.lineTo(4, size - 4);
  bctx.stroke();

  return {
    galvMap: makeTex(c, 1.5, 1, true, maxAniso, list),
    galvBump: makeTex(b, 1.5, 1, false, maxAniso, list),
    galvRough: makeTex(r, 1.5, 1, false, maxAniso, list),
  };
}

function buildSafetyStripeTexture(maxAniso: number, list: THREE.Texture[]): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);

  ctx.fillStyle = '#181a1d';
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = '#e5b832';
  for (let i = -size; i < size * 2; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 22, 0);
    ctx.lineTo(i + 278, size);
    ctx.lineTo(i + 256, size);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(255, 248, 200, 0.28)';
  for (let i = -size; i < size * 2; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i + 6, 0);
    ctx.lineTo(i + 12, 0);
    ctx.lineTo(i + 268, size);
    ctx.lineTo(i + 262, size);
    ctx.closePath();
    ctx.fill();
  }

  return makeTex(c, 1, 5.2, true, maxAniso, list);
}

function buildWoodGrainTextures(
  baseRgb: [number, number, number],
  grainDark: string,
  grainLight: string,
  seed: number,
  maxAniso: number,
  list: THREE.Texture[],
) {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const rand = seededRandom(seed);

  ctx.fillStyle = `rgb(${baseRgb[0]},${baseRgb[1]},${baseRgb[2]})`;
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#888888';
  bctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 95; i++) {
    const y = rand() * size;
    const isDark = rand() > 0.35;
    ctx.strokeStyle = isDark ? grainDark : grainLight;
    ctx.lineWidth = 0.9 + rand() * 2.4;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.quadraticCurveTo(size * 0.5, y + (rand() - 0.5) * 14, size, y + (rand() - 0.5) * 6);
    ctx.stroke();

    if (isDark) {
      bctx.strokeStyle = 'rgba(70,70,70,0.32)';
      bctx.lineWidth = 1.2;
      bctx.beginPath();
      bctx.moveTo(0, y);
      bctx.quadraticCurveTo(size * 0.5, y + (rand() - 0.5) * 14, size, y + (rand() - 0.5) * 6);
      bctx.stroke();
    }
  }

  return {
    map: makeTex(c, 1.5, 1.5, true, maxAniso, list),
    bump: makeTex(b, 1.5, 1.5, false, maxAniso, list),
  };
}

function buildFabricTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  const [b, bctx] = makeCanvas(size, size);
  const rand = seededRandom(7107);

  ctx.fillStyle = '#5c5852';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 3) {
    for (let x = 0; x < size; x += 3) {
      const n = rand();
      const v = Math.floor(82 + n * 24);
      ctx.fillStyle = `rgb(${v + 4},${v + 1},${v - 3})`;
      ctx.fillRect(x, y, 2, 2);

      const bv = Math.floor(96 + n * 64);
      bctx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bctx.fillRect(x, y, 2, 2);
    }
  }

  return {
    fabricMap: makeTex(c, 4, 4, true, maxAniso, list),
    fabricBump: makeTex(b, 4, 4, false, maxAniso, list),
  };
}

function buildExteriorTextures(maxAniso: number, list: THREE.Texture[]) {
  const size = 512;
  const [lc, lctx] = makeCanvas(size, size);
  const [lb, lbctx] = makeCanvas(size, size);
  const rand = seededRandom(8808);

  lctx.fillStyle = '#587942';
  lctx.fillRect(0, 0, size, size);
  lbctx.fillStyle = '#808080';
  lbctx.fillRect(0, 0, size, size);

  // Soft architectural lawn mow stripes
  lctx.fillStyle = 'rgba(132, 168, 92, 0.14)';
  lctx.fillRect(0, 0, size * 0.5, size);

  for (let i = 0; i < 4200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const g = 96 + Math.floor(rand() * 52);
    lctx.fillStyle = `rgb(${Math.floor(g * 0.68)},${g},${Math.floor(g * 0.44)})`;
    lctx.fillRect(x, y, 2, 4);

    const bv = 90 + Math.floor(rand() * 76);
    lbctx.fillStyle = `rgb(${bv},${bv},${bv})`;
    lbctx.fillRect(x, y, 2, 4);
  }

  // Brushed architectural exterior patio concrete pavers
  const [pc, pctx] = makeCanvas(size, size);
  const [pb, pbctx] = makeCanvas(size, size);
  pctx.fillStyle = '#c4bfb4';
  pctx.fillRect(0, 0, size, size);
  pbctx.fillStyle = '#888888';
  pbctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 900; i++) {
    const x = rand() * size;
    const y = rand() * size;
    pctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(90,86,78,0.08)';
    pctx.fillRect(x, y, 6 + rand() * 16, 1.5);
  }

  pctx.strokeStyle = 'rgba(98, 94, 86, 0.36)';
  pctx.lineWidth = 3;
  pctx.strokeRect(2, 2, size - 4, size - 4);
  pctx.beginPath();
  pctx.moveTo(0, size * 0.5);
  pctx.lineTo(size, size * 0.5);
  pctx.moveTo(size * 0.5, 0);
  pctx.lineTo(size * 0.5, size);
  pctx.stroke();

  pbctx.strokeStyle = '#323232';
  pbctx.lineWidth = 4;
  pbctx.beginPath();
  pbctx.moveTo(0, size * 0.5);
  pbctx.lineTo(size, size * 0.5);
  pbctx.moveTo(size * 0.5, 0);
  pbctx.lineTo(size * 0.5, size);
  pbctx.stroke();

  return {
    lawnMap: makeTex(lc, 18, 18, true, maxAniso, list),
    lawnBump: makeTex(lb, 18, 18, false, maxAniso, list),
    patioMap: makeTex(pc, 2.5, 3.2, true, maxAniso, list),
    patioBump: makeTex(pb, 2.5, 3.2, false, maxAniso, list),
  };
}

export function getSharedTexturePack(maxAnisotropy = 8): SharedTexturePack {
  if (sharedTextures) return sharedTextures;
  const all: THREE.Texture[] = [];
  const carpet = buildCarpetTextures(maxAnisotropy, all);
  const laminate = buildLaminateTextures(maxAnisotropy, all);
  const tile = buildTileTextures(maxAnisotropy, all);
  const concrete = buildConcreteTextures(maxAnisotropy, all);
  const drywallBump = buildDrywallBump(maxAnisotropy, all);
  const stone = buildStackedStoneTextures(maxAnisotropy, all);
  const quartz = buildQuartzTextures(maxAnisotropy, all);
  const steel = buildBrushedSteelTextures(maxAnisotropy, all);
  const galv = buildGalvanizedTextures(maxAnisotropy, all);
  const safetyStripeMap = buildSafetyStripeTexture(maxAnisotropy, all);
  const oakWood = buildWoodGrainTextures(
    [164, 128, 86],
    'rgba(82,52,26,0.18)',
    'rgba(232,202,160,0.14)',
    7001,
    maxAnisotropy,
    all,
  );
  const walnut = buildWoodGrainTextures(
    [68, 56, 48],
    'rgba(24,18,14,0.28)',
    'rgba(120,98,82,0.14)',
    7002,
    maxAnisotropy,
    all,
  );
  const fabric = buildFabricTextures(maxAnisotropy, all);
  const ext = buildExteriorTextures(maxAnisotropy, all);

  sharedTextures = {
    ...carpet,
    ...laminate,
    ...tile,
    ...concrete,
    drywallBump,
    ...stone,
    ...quartz,
    ...steel,
    ...galv,
    safetyStripeMap,
    oakWoodMap: oakWood.map,
    oakWoodBump: oakWood.bump,
    walnutMap: walnut.map,
    walnutBump: walnut.bump,
    ...fabric,
    ...ext,
    all,
  };
  return sharedTextures;
}

export function disposeSharedTexturePack(): void {
  if (!sharedTextures) return;
  for (const t of sharedTextures.all) t.dispose();
  sharedTextures = null;
}

/**
 * Creates a fresh per-plan PBR material set sharing cached procedural textures.
 * Disposing this library cleanly frees all per-plan materials without invalidating cached textures.
 */
export function createSceneMaterials(maxAnisotropy = 8): SceneMaterialLibrary {
  const tex = getSharedTexturePack(maxAnisotropy);
  const records: MaterialOpacityRecord[] = [];
  const created: THREE.Material[] = [];

  const track = <T extends THREE.Material>(
    material: T,
    category: MaterialOpacityRecord['category'],
  ): T => {
    created.push(material);
    records.push({
      material,
      baseOpacity: material.opacity,
      baseTransparent: material.transparent,
      baseDepthWrite: material.depthWrite,
      category,
    });
    return material;
  };

  const floor: Record<FlooringMaterial, THREE.MeshStandardMaterial> = {
    carpet: track(
      new THREE.MeshStandardMaterial({
        map: tex.carpetMap,
        bumpMap: tex.carpetBump,
        bumpScale: 0.008,
        roughnessMap: tex.carpetRough,
        roughness: 0.96,
        metalness: 0.0,
      }),
      'floor',
    ),
    laminate: track(
      new THREE.MeshStandardMaterial({
        map: tex.laminateMap,
        bumpMap: tex.laminateBump,
        bumpScale: 0.0045,
        roughnessMap: tex.laminateRough,
        roughness: 0.56,
        metalness: 0.03,
      }),
      'floor',
    ),
    tile: track(
      new THREE.MeshStandardMaterial({
        map: tex.tileMap,
        bumpMap: tex.tileBump,
        bumpScale: 0.005,
        roughnessMap: tex.tileRough,
        roughness: 0.48,
        metalness: 0.04,
      }),
      'floor',
    ),
    concrete: track(
      new THREE.MeshStandardMaterial({
        map: tex.concreteMap,
        bumpMap: tex.concreteBump,
        bumpScale: 0.0035,
        roughnessMap: tex.concreteRough,
        roughness: 0.54,
        metalness: 0.07,
      }),
      'floor',
    ),
  };

  return {
    floor,
    perimeterDrywall: track(
      new THREE.MeshStandardMaterial({
        color: 0xd0c9bc,
        bumpMap: tex.drywallBump,
        bumpScale: 0.0014,
        roughness: 0.88,
        metalness: 0.0,
      }),
      'exterior',
    ),
    interiorDrywall: track(
      new THREE.MeshStandardMaterial({
        color: 0xf1eee7,
        bumpMap: tex.drywallBump,
        bumpScale: 0.0012,
        roughness: 0.85,
        metalness: 0.0,
      }),
      'wall',
    ),
    acousticDrywall: track(
      new THREE.MeshStandardMaterial({
        color: 0xeae6dd,
        bumpMap: tex.drywallBump,
        bumpScale: 0.0014,
        roughness: 0.87,
        metalness: 0.0,
      }),
      'wall',
    ),
    cutawayCap: track(
      new THREE.MeshStandardMaterial({
        color: 0x222120,
        roughness: 0.65,
        metalness: 0.14,
      }),
      'wall',
    ),
    baseboard: track(
      new THREE.MeshStandardMaterial({
        color: 0xf7f6f2,
        roughness: 0.36,
        metalness: 0.0,
      }),
      'wall',
    ),
    ceilingDrywall: track(
      new THREE.MeshStandardMaterial({
        color: 0xf4f2ec,
        emissive: 0x3b3832,
        emissiveIntensity: 0.38,
        roughness: 0.92,
        metalness: 0.0,
        side: THREE.DoubleSide,
      }),
      'ceiling',
    ),
    soffitDrywall: track(
      new THREE.MeshStandardMaterial({
        color: 0xedeae2,
        emissive: 0x33302b,
        emissiveIntensity: 0.3,
        roughness: 0.9,
        metalness: 0.0,
      }),
      'ceiling',
    ),
    recessedTrim: track(
      new THREE.MeshStandardMaterial({
        color: 0x252628,
        roughness: 0.45,
        metalness: 0.3,
      }),
      'ceiling',
    ),
    recessedGlow: track(
      new THREE.MeshStandardMaterial({
        color: 0xfff3da,
        emissive: 0xffdfaa,
        emissiveIntensity: 1.4,
        roughness: 0.25,
      }),
      'ceiling',
    ),
    skylightFrame: track(
      new THREE.MeshStandardMaterial({
        color: 0xe9e8e3,
        roughness: 0.42,
        metalness: 0.08,
      }),
      'ceiling',
    ),
    skylightGlow: track(
      new THREE.MeshStandardMaterial({
        color: 0xf4faff,
        emissive: 0xdff1ff,
        emissiveIntensity: 1.25,
        roughness: 0.2,
      }),
      'ceiling',
    ),
    steelBeam: track(
      new THREE.MeshStandardMaterial({
        color: 0x1c1e22,
        roughness: 0.32,
        metalness: 0.74,
      }),
      'structural',
    ),
    galvanizedMetal: track(
      new THREE.MeshStandardMaterial({
        map: tex.galvMap,
        bumpMap: tex.galvBump,
        bumpScale: 0.005,
        roughnessMap: tex.galvRough,
        roughness: 0.48,
        metalness: 0.76,
      }),
      'structural',
    ),
    safetyPole: track(
      new THREE.MeshStandardMaterial({
        map: tex.safetyStripeMap,
        roughness: 0.34,
        metalness: 0.48,
      }),
      'structural',
    ),
    poleBlack: track(
      new THREE.MeshStandardMaterial({
        color: 0x1b1d20,
        roughness: 0.36,
        metalness: 0.68,
      }),
      'structural',
    ),
    poleEncased: track(
      new THREE.MeshStandardMaterial({
        color: 0xf0ede6,
        bumpMap: tex.drywallBump,
        bumpScale: 0.0012,
        roughness: 0.85,
        metalness: 0.0,
      }),
      'wall',
    ),
    stoneFireplace: track(
      new THREE.MeshStandardMaterial({
        map: tex.stoneMap,
        bumpMap: tex.stoneBump,
        bumpScale: 0.018,
        roughnessMap: tex.stoneRough,
        roughness: 0.9,
        metalness: 0.04,
      }),
      'exterior',
    ),
    mantelWood: track(
      new THREE.MeshStandardMaterial({
        map: tex.walnutMap,
        bumpMap: tex.walnutBump,
        bumpScale: 0.003,
        roughness: 0.46,
        metalness: 0.05,
      }),
      'exterior',
    ),
    fireboxDark: track(
      new THREE.MeshStandardMaterial({
        color: 0x101113,
        roughness: 0.35,
        metalness: 0.55,
      }),
      'exterior',
    ),
    emberGlow: track(
      new THREE.MeshStandardMaterial({
        color: 0xffa640,
        emissive: 0xe86c16,
        emissiveIntensity: 1.45,
        roughness: 0.5,
      }),
      'exterior',
    ),
    underStairDoor: track(
      new THREE.MeshStandardMaterial({
        color: 0x45494e,
        roughness: 0.44,
        metalness: 0.05,
      }),
      'wall',
    ),
    interiorDoor: track(
      new THREE.MeshStandardMaterial({
        color: 0xf4f2ec,
        roughness: 0.4,
        metalness: 0.02,
      }),
      'wall',
    ),
    barnDoorWood: track(
      new THREE.MeshStandardMaterial({
        map: tex.walnutMap,
        bumpMap: tex.walnutBump,
        bumpScale: 0.004,
        color: 0x9b8064,
        roughness: 0.52,
        metalness: 0.04,
      }),
      'wall',
    ),
    barnTrackBlack: track(
      new THREE.MeshStandardMaterial({
        color: 0x17181a,
        roughness: 0.36,
        metalness: 0.78,
      }),
      'wall',
    ),
    frenchDoorFrame: track(
      new THREE.MeshStandardMaterial({
        color: 0x202226,
        roughness: 0.36,
        metalness: 0.55,
      }),
      'wall',
    ),
    doorHardware: track(
      new THREE.MeshStandardMaterial({
        color: 0x232528,
        roughness: 0.28,
        metalness: 0.82,
      }),
      'wall',
    ),
    brassHardware: track(
      new THREE.MeshStandardMaterial({
        color: 0xd4aa4e,
        roughness: 0.24,
        metalness: 0.88,
      }),
      'furniture',
    ),
    chromeHardware: track(
      new THREE.MeshStandardMaterial({
        color: 0xdce1e6,
        roughness: 0.14,
        metalness: 0.94,
      }),
      'furniture',
    ),
    woodTread: track(
      new THREE.MeshStandardMaterial({
        map: tex.oakWoodMap,
        bumpMap: tex.oakWoodBump,
        bumpScale: 0.003,
        color: 0xb6956e,
        roughness: 0.42,
        metalness: 0.04,
      }),
      'wall',
    ),
    ironBaluster: track(
      new THREE.MeshStandardMaterial({
        color: 0x18191c,
        roughness: 0.36,
        metalness: 0.76,
      }),
      'wall',
    ),
    windowFrame: track(
      new THREE.MeshStandardMaterial({
        color: 0xf7f7f4,
        roughness: 0.34,
        metalness: 0.06,
      }),
      'exterior',
    ),
    windowGlass: track(
      new THREE.MeshPhysicalMaterial({
        color: 0xd4eaf8,
        transparent: true,
        opacity: 0.3,
        roughness: 0.05,
        metalness: 0.08,
        reflectivity: 0.92,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        depthWrite: false,
      }),
      'glass',
    ),
    showerGlass: track(
      new THREE.MeshPhysicalMaterial({
        color: 0xe2f3f7,
        transparent: true,
        opacity: 0.24,
        roughness: 0.04,
        metalness: 0.05,
        reflectivity: 0.95,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        depthWrite: false,
      }),
      'glass',
    ),
    frenchGlass: track(
      new THREE.MeshPhysicalMaterial({
        color: 0xe6f2fa,
        transparent: true,
        opacity: 0.22,
        roughness: 0.05,
        metalness: 0.06,
        reflectivity: 0.9,
        depthWrite: false,
      }),
      'glass',
    ),
    vanityMirror: track(
      new THREE.MeshStandardMaterial({
        color: 0xe2e8ee,
        roughness: 0.04,
        metalness: 0.96,
      }),
      'furniture',
    ),
    ledBacklight: track(
      new THREE.MeshStandardMaterial({
        color: 0xfff2d6,
        emissive: 0xffdf9e,
        emissiveIntensity: 1.25,
        roughness: 0.3,
      }),
      'furniture',
    ),
    underCabinetGlow: track(
      new THREE.MeshStandardMaterial({
        color: 0xffefc8,
        emissive: 0xffd584,
        emissiveIntensity: 1.1,
        roughness: 0.3,
      }),
      'furniture',
    ),
    applianceSteel: track(
      new THREE.MeshStandardMaterial({
        map: tex.steelMap,
        roughnessMap: tex.steelRough,
        roughness: 0.34,
        metalness: 0.86,
      }),
      'furniture',
    ),
    applianceWhite: track(
      new THREE.MeshStandardMaterial({
        color: 0xf1f2ef,
        roughness: 0.26,
        metalness: 0.1,
      }),
      'furniture',
    ),
    applianceDark: track(
      new THREE.MeshStandardMaterial({
        color: 0x202226,
        roughness: 0.32,
        metalness: 0.42,
      }),
      'furniture',
    ),
    counterQuartz: track(
      new THREE.MeshStandardMaterial({
        map: tex.quartzMap,
        roughnessMap: tex.quartzRough,
        roughness: 0.22,
        metalness: 0.04,
      }),
      'furniture',
    ),
    cabinetLight: track(
      new THREE.MeshStandardMaterial({
        color: 0xe6e1d7,
        roughness: 0.48,
        metalness: 0.02,
      }),
      'furniture',
    ),
    cabinetRecess: track(
      new THREE.MeshStandardMaterial({
        color: 0xd9d3c7,
        roughness: 0.56,
        metalness: 0.02,
      }),
      'furniture',
    ),
    cabinetIsland: track(
      new THREE.MeshStandardMaterial({
        color: 0x353f48,
        roughness: 0.46,
        metalness: 0.06,
      }),
      'furniture',
    ),
    sofaFabric: track(
      new THREE.MeshStandardMaterial({
        map: tex.fabricMap,
        bumpMap: tex.fabricBump,
        bumpScale: 0.005,
        color: 0xc2bcb3,
        roughness: 0.92,
        metalness: 0.0,
      }),
      'furniture',
    ),
    cushionAccent: track(
      new THREE.MeshStandardMaterial({
        color: 0xd4963c,
        bumpMap: tex.fabricBump,
        bumpScale: 0.004,
        roughness: 0.88,
        metalness: 0.0,
      }),
      'furniture',
    ),
    cushionCream: track(
      new THREE.MeshStandardMaterial({
        color: 0xebe4d7,
        bumpMap: tex.fabricBump,
        bumpScale: 0.004,
        roughness: 0.9,
        metalness: 0.0,
      }),
      'furniture',
    ),
    bedHeadboard: track(
      new THREE.MeshStandardMaterial({
        map: tex.fabricMap,
        bumpMap: tex.fabricBump,
        bumpScale: 0.004,
        color: 0x8d857b,
        roughness: 0.88,
        metalness: 0.0,
      }),
      'furniture',
    ),
    bedLinen: track(
      new THREE.MeshStandardMaterial({
        color: 0xf4f0e8,
        roughness: 0.9,
        metalness: 0.0,
      }),
      'furniture',
    ),
    bedThrow: track(
      new THREE.MeshStandardMaterial({
        color: 0x4f616d,
        bumpMap: tex.fabricBump,
        bumpScale: 0.004,
        roughness: 0.88,
        metalness: 0.0,
      }),
      'furniture',
    ),
    warmOak: track(
      new THREE.MeshStandardMaterial({
        map: tex.oakWoodMap,
        bumpMap: tex.oakWoodBump,
        bumpScale: 0.003,
        roughness: 0.44,
        metalness: 0.04,
      }),
      'furniture',
    ),
    walnutWood: track(
      new THREE.MeshStandardMaterial({
        map: tex.walnutMap,
        bumpMap: tex.walnutBump,
        bumpScale: 0.003,
        roughness: 0.42,
        metalness: 0.05,
      }),
      'furniture',
    ),
    porcelain: track(
      new THREE.MeshStandardMaterial({
        color: 0xf9f9f6,
        roughness: 0.14,
        metalness: 0.04,
      }),
      'furniture',
    ),
    screenDark: track(
      new THREE.MeshStandardMaterial({
        color: 0x101215,
        roughness: 0.12,
        metalness: 0.45,
      }),
      'furniture',
    ),
    screenGlass: track(
      new THREE.MeshPhysicalMaterial({
        color: 0x14181f,
        roughness: 0.08,
        metalness: 0.2,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
      }),
      'furniture',
    ),
    pantryShelf: track(
      new THREE.MeshStandardMaterial({
        color: 0xdfd8cc,
        roughness: 0.58,
        metalness: 0.02,
      }),
      'furniture',
    ),
    breakerPanel: track(
      new THREE.MeshStandardMaterial({
        color: 0x676d74,
        roughness: 0.42,
        metalness: 0.58,
      }),
      'mep',
    ),
    subpanelBox: track(
      new THREE.MeshStandardMaterial({
        color: 0x4cc9f0,
        emissive: 0x165f7a,
        emissiveIntensity: 0.28,
        roughness: 0.34,
        metalness: 0.56,
      }),
      'mep',
    ),
    conduitCyan: track(
      new THREE.MeshStandardMaterial({
        color: 0x4cc9f0,
        emissive: 0x1f82a3,
        emissiveIntensity: 0.4,
        roughness: 0.28,
        metalness: 0.65,
      }),
      'mep',
    ),
    ervHousing: track(
      new THREE.MeshStandardMaterial({
        color: 0xdce2e8,
        roughness: 0.34,
        metalness: 0.52,
      }),
      'mep',
    ),
    roughInRed: track(
      new THREE.MeshStandardMaterial({
        color: 0xd9483b,
        roughness: 0.42,
        metalness: 0.08,
      }),
      'mep',
    ),
    waterShutoffBrass: track(
      new THREE.MeshStandardMaterial({
        color: 0xd1a33b,
        roughness: 0.26,
        metalness: 0.86,
      }),
      'mep',
    ),
    sumpLid: track(
      new THREE.MeshStandardMaterial({
        color: 0x25272b,
        roughness: 0.6,
        metalness: 0.14,
      }),
      'mep',
    ),
    doorSwingArc: track(
      new THREE.LineBasicMaterial({
        color: 0x9b988f,
        transparent: true,
        opacity: 0.38,
      }),
      'wall',
    ),
    // Blueprint mode materials
    blueprintFloorTape: track(
      new THREE.MeshBasicMaterial({
        color: 0x4cc9f0,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      'blueprint',
    ),
    blueprintPerimeterTape: track(
      new THREE.MeshBasicMaterial({
        color: 0xe5a93c,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      'blueprint',
    ),
    blueprintGlassWall: track(
      new THREE.MeshPhysicalMaterial({
        color: 0x4cc9f0,
        emissive: 0x103c52,
        emissiveIntensity: 0.35,
        transparent: true,
        opacity: 0.16,
        roughness: 0.15,
        metalness: 0.1,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      'blueprint',
    ),
    blueprintSwingArc: track(
      new THREE.LineBasicMaterial({
        color: 0xe5a93c,
        transparent: true,
        opacity: 0.88,
      }),
      'blueprint',
    ),
    // X-Ray structural & MEP highlights
    xrayPoleEncased: track(
      new THREE.MeshStandardMaterial({
        color: 0x3dd68c,
        emissive: 0x1c995c,
        emissiveIntensity: 0.85,
        roughness: 0.25,
        metalness: 0.3,
      }),
      'xray',
    ),
    xrayPoleExposed: track(
      new THREE.MeshStandardMaterial({
        color: 0xff6b6b,
        emissive: 0xc93535,
        emissiveIntensity: 0.9,
        roughness: 0.25,
        metalness: 0.3,
      }),
      'xray',
    ),
    xrayBeamSolid: track(
      new THREE.MeshStandardMaterial({
        color: 0xe5a93c,
        emissive: 0x996712,
        emissiveIntensity: 0.65,
        transparent: true,
        opacity: 0.82,
        roughness: 0.3,
        metalness: 0.5,
      }),
      'xray',
    ),
    xrayHvacSolid: track(
      new THREE.MeshStandardMaterial({
        color: 0x4cc9f0,
        emissive: 0x186e8f,
        emissiveIntensity: 0.55,
        transparent: true,
        opacity: 0.62,
        roughness: 0.3,
        metalness: 0.45,
      }),
      'xray',
    ),
    xrayErvZone: track(
      new THREE.MeshBasicMaterial({
        color: 0x4cc9f0,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      'xray',
    ),
    xrayErvEdge: track(
      new THREE.LineBasicMaterial({
        color: 0x4cc9f0,
        transparent: true,
        opacity: 0.9,
      }),
      'xray',
    ),
    xrayNecZone: track(
      new THREE.MeshBasicMaterial({
        color: 0xe5a93c,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      'xray',
    ),
    xrayNecEdge: track(
      new THREE.LineBasicMaterial({
        color: 0xe5a93c,
        transparent: true,
        opacity: 0.92,
      }),
      'xray',
    ),
    bookAccentA: track(
      new THREE.MeshStandardMaterial({ color: 0x3b4d5e, roughness: 0.78 }),
      'furniture',
    ),
    bookAccentB: track(
      new THREE.MeshStandardMaterial({ color: 0xa45c3c, roughness: 0.78 }),
      'furniture',
    ),
    bookAccentC: track(
      new THREE.MeshStandardMaterial({ color: 0xd5c9b6, roughness: 0.8 }),
      'furniture',
    ),
    records,
    dispose: () => {
      for (const m of created) m.dispose();
    },
  };
}
