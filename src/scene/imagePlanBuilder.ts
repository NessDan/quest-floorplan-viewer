import * as THREE from 'three';
import type { BuiltPlanHandles, CustomImagePlanSpec, ViewStyleMode } from '../types';

const KEY_SOFTNESS = 0.06;
const CUTAWAY_HEIGHT_M = 42 * 0.0254; // 42" = 1.0668m

function srgbByteToLinear(byteVal: number): number {
  const c = byteVal / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// ---- Morphological 2D image processing helpers for wall & furniture extrusion ----

function morph(src: Uint8Array, w: number, h: number, iterations: number, dilateOp: boolean): Uint8Array {
  let a = Uint8Array.from(src);
  for (let k = 0; k < iterations; k++) {
    const b = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const up = y > 0 ? a[i - w] : 0;
        const dn = y < h - 1 ? a[i + w] : 0;
        const lf = x > 0 ? a[i - 1] : 0;
        const rt = x < w - 1 ? a[i + 1] : 0;
        b[i] = dilateOp ? (a[i] | up | dn | lf | rt ? 1 : 0) : a[i] && up && dn && lf && rt ? 1 : 0;
      }
    }
    a = b;
  }
  return a;
}

const dilate = (m: Uint8Array, w: number, h: number, it: number) => morph(m, w, h, it, true);
const erode = (m: Uint8Array, w: number, h: number, it: number) => morph(m, w, h, it, false);
const opening = (m: Uint8Array, w: number, h: number, it: number) => dilate(erode(m, w, h, it), w, h, it);
const closing = (m: Uint8Array, w: number, h: number, it: number) => erode(dilate(m, w, h, it), w, h, it);

function and2(a: Uint8Array, b: Uint8Array): Uint8Array {
  const o = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = a[i] && b[i] ? 1 : 0;
  return o;
}

function and3(a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array {
  const o = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = a[i] && b[i] && c[i] ? 1 : 0;
  return o;
}

function notM(a: Uint8Array): Uint8Array {
  const o = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = a[i] ? 0 : 1;
  return o;
}

function or2(a: Uint8Array, b: Uint8Array): Uint8Array {
  const o = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = a[i] || b[i] ? 1 : 0;
  return o;
}

function floodOutside(mask: Uint8Array, w: number, h: number): Uint8Array {
  const vis = new Uint8Array(w * h);
  const st: number[] = [];
  const tryPush = (x: number, y: number) => {
    const i = y * w + x;
    if (!mask[i] && !vis[i]) {
      vis[i] = 1;
      st.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    tryPush(x, 0);
    tryPush(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    tryPush(0, y);
    tryPush(w - 1, y);
  }
  while (st.length > 0) {
    const i = st.pop()!;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) tryPush(x - 1, y);
    if (x < w - 1) tryPush(x + 1, y);
    if (y > 0) tryPush(x, y - 1);
    if (y < h - 1) tryPush(x, y + 1);
  }
  return vis;
}

function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = Uint8Array.from(mask);
  const vis = floodOutside(mask, w, h);
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] && !vis[i]) out[i] = 1;
  }
  return out;
}

function removeSmall(mask: Uint8Array, w: number, h: number, minArea: number): Uint8Array {
  const out = Uint8Array.from(mask);
  const vis = new Uint8Array(w * h);
  for (let s = 0; s < w * h; s++) {
    if (mask[s] && !vis[s]) {
      const comp = [s];
      const st = [s];
      vis[s] = 1;
      while (st.length > 0) {
        const i = st.pop()!;
        const x = i % w;
        const y = (i / w) | 0;
        if (x > 0 && mask[i - 1] && !vis[i - 1]) {
          vis[i - 1] = 1;
          st.push(i - 1);
          comp.push(i - 1);
        }
        if (x < w - 1 && mask[i + 1] && !vis[i + 1]) {
          vis[i + 1] = 1;
          st.push(i + 1);
          comp.push(i + 1);
        }
        if (y > 0 && mask[i - w] && !vis[i - w]) {
          vis[i - w] = 1;
          st.push(i - w);
          comp.push(i - w);
        }
        if (y < h - 1 && mask[i + w] && !vis[i + w]) {
          vis[i + w] = 1;
          st.push(i + w);
          comp.push(i + w);
        }
      }
      if (comp.length < minArea) {
        for (const idx of comp) out[idx] = 0;
      }
    }
  }
  return out;
}

function detectDominantFloorColor(img: HTMLImageElement, aspect: number): { r: number; g: number; b: number } {
  const n = 100;
  const dc = document.createElement('canvas');
  dc.width = n;
  dc.height = Math.max(1, Math.round(n / aspect));
  const ctx = dc.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { r: 235, g: 205, b: 172 };
  ctx.drawImage(img, 0, 0, dc.width, dc.height);
  const d = ctx.getImageData(0, 0, dc.width, dc.height).data;
  const hist = new Map<number, number>();
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (lum < 70) continue;
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  let best = -1;
  let bk = 0;
  for (const [k, v] of hist) {
    if (v > best) {
      best = v;
      bk = k;
    }
  }
  if (best < 0) return { r: 235, g: 205, b: 172 };
  return {
    r: (((bk >> 8) & 15) << 4) + 8,
    g: (((bk >> 4) & 15) << 4) + 8,
    b: ((bk & 15) << 4) + 8,
  };
}

/**
 * Builds an indexed-normal PBR BufferGeometry from a binary voxel occupancy grid,
 * anchored in exact meters around (originU, originV) -> (0, 0, 0).
 */
function buildPbrExtrusionGeometry(
  occ: Uint8Array,
  cols: number,
  rows: number,
  widthM: number,
  depthM: number,
  originU: number,
  originV: number,
  colorFn: (c: number, r: number) => [number, number, number],
  topColorOverride?: [number, number, number],
): THREE.BufferGeometry | null {
  const X = (c: number) => (c / cols - originU) * widthM;
  const Z = (r: number) => (r / rows - originV) * depthM;
  const at = (c: number, r: number) => (c < 0 || r < 0 || c >= cols || r >= rows ? 0 : occ[r * cols + c]);

  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];

  const pushV = (p: [number, number, number], n: [number, number, number], rgb: [number, number, number]) => {
    // Subtle ambient occlusion gradient toward base of walls/furniture
    const ao = 0.84 + 0.16 * p[1];
    pos.push(p[0], p[1], p[2]);
    norm.push(n[0], n[1], n[2]);
    col.push(rgb[0] * ao, rgb[1] * ao, rgb[2] * ao);
  };

  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
    rgb: [number, number, number],
  ) => {
    // Emit CCW front-facing triangles so geometric normal matches declared outward normal n (dot = +1)
    pushV(a, n, rgb);
    pushV(c, n, rgb);
    pushV(b, n, rgb);
    pushV(a, n, rgb);
    pushV(d, n, rgb);
    pushV(c, n, rgb);
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!occ[r * cols + c]) continue;
      const bs = colorFn(c, r);
      const topCol = topColorOverride ?? bs;
      const x0 = X(c);
      const x1 = X(c + 1);
      const z0 = Z(r);
      const z1 = Z(r + 1);

      // -X face
      if (!at(c - 1, r)) quad([x0, 0, z0], [x0, 1, z0], [x0, 1, z1], [x0, 0, z1], [-1, 0, 0], bs);
      // +X face
      if (!at(c + 1, r)) quad([x1, 0, z1], [x1, 1, z1], [x1, 1, z0], [x1, 0, z0], [1, 0, 0], bs);
      // -Z face
      if (!at(c, r - 1)) quad([x1, 0, z0], [x1, 1, z0], [x0, 1, z0], [x0, 0, z0], [0, 0, -1], bs);
      // +Z face
      if (!at(c, r + 1)) quad([x0, 0, z1], [x0, 1, z1], [x1, 1, z1], [x1, 0, z1], [0, 0, 1], bs);
      // +Y top cap
      quad([x0, 1, z0], [x1, 1, z0], [x1, 1, z1], [x0, 1, z1], [0, 1, 0], topCol);
    }
  }

  if (pos.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a high-craft Three.js group for a custom uploaded 2D floorplan image (PNG/JPG/WebP/SVG),
 * anchored at origin (originU, originV) -> (0, 0, 0) in meters, with GPU smoothstep chroma-key
 * background knockout and optional PBR morphological 3D wall & furniture extrusion.
 */
export function buildCustomImagePlanGroup(spec: CustomImagePlanSpec): BuiltPlanHandles {
  const root = new THREE.Group();
  root.name = `CustomImagePlan_${spec.id}`;

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const texs: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  let disposed = false;
  let currentStyle: ViewStyleMode = 'full';
  let currentOpacity = 0.9;

  const aspect =
    spec.naturalWidth > 0 && spec.naturalHeight > 0
      ? spec.naturalWidth / spec.naturalHeight
      : 1;
  const widthM = Math.max(0.5, spec.realWidthMeters || 12);
  const depthM = widthM / aspect;
  const wallHeightM = Math.max(0.3, spec.wallHeightMeters || 9 * 0.3048);
  const objectHeightM = Math.max(0.15, spec.objectHeightMeters || 3 * 0.3048);

  const keyColorLinear = new THREE.Color().setRGB(
    spec.keyColorRgb[0] / 255,
    spec.keyColorRgb[1] / 255,
    spec.keyColorRgb[2] / 255,
    THREE.SRGBColorSpace,
  );

  // 1. Textured Floorplan Plane with GPU Smoothstep Chroma-Key Background Knockout
  const loader = new THREE.TextureLoader();
  const planTex = loader.load(spec.imageUrl);
  planTex.colorSpace = THREE.SRGBColorSpace;
  planTex.anisotropy = 8;
  texs.push(planTex);

  const planeMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: planTex,
      transparent: true,
      opacity: currentOpacity,
      side: THREE.DoubleSide,
      toneMapped: false,
      depthWrite: false,
      alphaTest: 0.015,
    }),
  );

  planeMat.onBeforeCompile = (shader) => {
    shader.uniforms.uKeyColor = { value: keyColorLinear };
    shader.uniforms.uKeyThresh = { value: spec.keyThreshold };
    shader.uniforms.uKeySoft = { value: KEY_SOFTNESS };
    shader.uniforms.uKeyEnabled = { value: spec.keyEnabled ? 1.0 : 0.0 };
    shader.fragmentShader =
      'uniform vec3 uKeyColor;\nuniform float uKeyThresh;\nuniform float uKeySoft;\nuniform float uKeyEnabled;\n' +
      shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
       if (uKeyEnabled > 0.5) {
         float kd = distance(sampledDiffuseColor.rgb, uKeyColor);
         diffuseColor.a *= smoothstep(uKeyThresh, uKeyThresh + uKeySoft, kd);
       }`,
    );
    planeMat.userData.shader = shader;
  };

  const planeGeo = trackGeo(new THREE.PlaneGeometry(widthM, depthM));
  const planeMesh = new THREE.Mesh(planeGeo, planeMat);
  planeMesh.rotation.x = -Math.PI * 0.5;
  planeMesh.position.set(
    (0.5 - spec.originU) * widthM,
    0.004,
    (0.5 - spec.originV) * depthM,
  );
  root.add(planeMesh);

  // 2. Crisp Amber Origin Datum Crosshair at (0, 0, 0)
  const datumGroup = new THREE.Group();
  const datumMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xe5a93c,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  const ring = new THREE.Mesh(trackGeo(new THREE.RingGeometry(0.11, 0.145, 32)), datumMat);
  ring.rotation.x = -Math.PI * 0.5;
  ring.position.y = 0.012;
  const barX = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.42, 0.024)), datumMat);
  barX.rotation.x = -Math.PI * 0.5;
  barX.position.y = 0.012;
  const barZ = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.024, 0.42)), datumMat);
  barZ.rotation.x = -Math.PI * 0.5;
  barZ.position.y = 0.012;
  datumGroup.add(ring, barX, barZ);
  root.add(datumGroup);

  // 3. PBR Morphological 3D Extruded Walls & Objects (asynchronously generated from image pixels)
  const wallGroup = new THREE.Group();
  wallGroup.name = 'ExtrudedWalls';
  const objGroup = new THREE.Group();
  objGroup.name = 'ExtrudedObjects';
  wallGroup.scale.set(1, wallHeightM, 1);
  objGroup.scale.set(1, objectHeightM, 1);
  root.add(wallGroup, objGroup);

  const wallMat = trackMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.76,
      metalness: 0.04,
      side: THREE.DoubleSide,
    }),
  );
  const objMat = trackMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.06,
      side: THREE.DoubleSide,
    }),
  );

  const syncVisuals = () => {
    const showExtrusions = spec.extrudeWalls && currentStyle !== 'blueprint';
    wallGroup.visible = showExtrusions;
    objGroup.visible = showExtrusions;

    const targetWallH =
      currentStyle === 'cutaway' ? Math.min(wallHeightM, CUTAWAY_HEIGHT_M) : wallHeightM;
    wallGroup.scale.set(1, targetWallH, 1);
    objGroup.scale.set(1, objectHeightM, 1);

    planeMat.opacity = currentOpacity;

    const wallAlpha = currentStyle === 'xray' ? Math.min(currentOpacity, 0.3) : currentOpacity;
    const objAlpha = currentStyle === 'xray' ? Math.min(currentOpacity, 0.72) : currentOpacity;

    const wallOpaque = wallAlpha >= 0.99;
    wallMat.transparent = !wallOpaque;
    wallMat.opacity = wallAlpha;
    wallMat.depthWrite = wallOpaque;
    wallMat.needsUpdate = true;

    const objOpaque = objAlpha >= 0.99;
    objMat.transparent = !objOpaque;
    objMat.opacity = objAlpha;
    objMat.depthWrite = objOpaque;
    objMat.needsUpdate = true;
  };

  if (spec.extrudeWalls && typeof document !== 'undefined') {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (disposed) return;
      try {
        const W = 720;
        const H = Math.max(1, Math.round(W / aspect));
        const pc = document.createElement('canvas');
        pc.width = W;
        pc.height = H;
        const ctx = pc.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, W, H);
        const d = ctx.getImageData(0, 0, W, H).data;
        const N = W * H;

        const fc = detectDominantFloorColor(img, aspect);
        const dRB = fc.r - fc.b;
        const floor = new Uint8Array(N);
        const dark = new Uint8Array(N);
        for (let i = 0; i < N; i++) {
          const o = i * 4;
          const R = d[o];
          const G = d[o + 1];
          const B = d[o + 2];
          dark[i] = 0.299 * R + 0.587 * G + 0.114 * B < 58 ? 1 : 0;
          const dr = R - fc.r;
          const dg = G - fc.g;
          const db = B - fc.b;
          floor[i] = dr * dr + dg * dg + db * db < 4900 && Math.abs(R - B - dRB) < 28 ? 1 : 0;
        }

        const F = fillHoles(closing(floor, W, H, 5), W, H);
        const outside = floodOutside(F, W, H);
        let walls = opening(and2(dark, dilate(F, W, H, 5)), W, H, 2);
        const extWall = and2(walls, dilate(outside, W, H, 7));
        const thickBlob = and2(dilate(erode(dark, W, H, 4), W, H, 6), F);
        walls = and2(walls, notM(or2(extWall, thickBlob)));

        let obj = or2(and3(F, notM(floor), notM(dark)), thickBlob);
        obj = and2(obj, notM(dilate(walls, W, H, 1)));
        obj = opening(obj, W, H, 1);
        obj = removeSmall(obj, W, H, 24);

        const gridMax = 260;
        const gc = aspect >= 1 ? gridMax : Math.max(1, Math.round(gridMax * aspect));
        const gr = aspect >= 1 ? Math.max(1, Math.round(gridMax / aspect)) : gridMax;

        const downsample = (m: Uint8Array) => {
          const occ = new Uint8Array(gc * gr);
          for (let r = 0; r < gr; r++) {
            for (let c = 0; c < gc; c++) {
              const x0 = ((c * W) / gc) | 0;
              const x1 = (((c + 1) * W) / gc) | 0;
              const y0 = ((r * H) / gr) | 0;
              const y1 = (((r + 1) * H) / gr) | 0;
              let cnt = 0;
              let tot = 0;
              for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                  tot++;
                  cnt += m[y * W + x];
                }
              }
              occ[r * gc + c] = tot > 0 && cnt / tot > 0.3 ? 1 : 0;
            }
          }
          return occ;
        };

        const occW = downsample(walls);
        const occO0 = downsample(obj);
        const occO = new Uint8Array(gc * gr);
        for (let i = 0; i < gc * gr; i++) {
          occO[i] = occO0[i] && !occW[i] ? 1 : 0;
        }

        const wallColor: [number, number, number] = [
          srgbByteToLinear(234),
          srgbByteToLinear(230),
          srgbByteToLinear(222),
        ];
        const wallCapColor: [number, number, number] = [
          srgbByteToLinear(42),
          srgbByteToLinear(41),
          srgbByteToLinear(39),
        ];
        const objDef: [number, number, number] = [
          srgbByteToLinear(162),
          srgbByteToLinear(168),
          srgbByteToLinear(176),
        ];

        const cellCol: ([number, number, number] | undefined)[] = new Array(gc * gr);
        for (let r = 0; r < gr; r++) {
          for (let c = 0; c < gc; c++) {
            if (!occO[r * gc + c]) continue;
            const x0 = ((c * W) / gc) | 0;
            const x1 = (((c + 1) * W) / gc) | 0;
            const y0 = ((r * H) / gr) | 0;
            const y1 = (((r + 1) * H) / gr) | 0;
            let R = 0;
            let G = 0;
            let B = 0;
            let n = 0;
            for (let y = y0; y < y1; y++) {
              for (let x = x0; x < x1; x++) {
                if (!obj[y * W + x]) continue;
                const o = (y * W + x) * 4;
                R += d[o];
                G += d[o + 1];
                B += d[o + 2];
                n++;
              }
            }
            cellCol[r * gc + c] =
              n > 0
                ? [srgbByteToLinear(R / n), srgbByteToLinear(G / n), srgbByteToLinear(B / n)]
                : objDef;
          }
        }

        const wallGeo = buildPbrExtrusionGeometry(
          occW,
          gc,
          gr,
          widthM,
          depthM,
          spec.originU,
          spec.originV,
          () => wallColor,
          wallCapColor,
        );
        if (wallGeo) {
          trackGeo(wallGeo);
          const wallMesh = new THREE.Mesh(wallGeo, wallMat);
          wallMesh.castShadow = true;
          wallMesh.receiveShadow = true;
          wallGroup.add(wallMesh);
        }

        const objGeo = buildPbrExtrusionGeometry(
          occO,
          gc,
          gr,
          widthM,
          depthM,
          spec.originU,
          spec.originV,
          (c, r) => cellCol[r * gc + c] ?? objDef,
        );
        if (objGeo) {
          trackGeo(objGeo);
          const objMesh = new THREE.Mesh(objGeo, objMat);
          objMesh.castShadow = true;
          objMesh.receiveShadow = true;
          objGroup.add(objMesh);
        }

        syncVisuals();
      } catch {
        // Cross-origin tainted canvas fallback: flat plane still renders cleanly
      }
    };
    img.src = spec.imageUrl;
  }

  syncVisuals();

  return {
    root,
    setViewStyle(mode: ViewStyleMode) {
      currentStyle = mode;
      syncVisuals();
    },
    setHideExteriorWalls(_hide: boolean) {
      // Custom image extrusion automatically strips exterior perimeter walls
    },
    setOpacity(alpha: number) {
      currentOpacity = THREE.MathUtils.clamp(alpha, 0.05, 1.0);
      syncVisuals();
    },
    updateCeilingVisibility(_cameraWorldY: number, _mode: 'orbit' | 'walk' | 'vr' | 'ar') {
      // Custom 2D images do not generate an overhead ceiling plane
    },
    dispose() {
      disposed = true;
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
      for (const t of texs) t.dispose();
    },
  };
}
