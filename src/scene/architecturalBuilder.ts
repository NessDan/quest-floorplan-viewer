import * as THREE from 'three';
import type {
  BasementShell,
  BuiltPlanHandles,
  CeilingObstruction,
  Fixture,
  FlooringMaterial,
  FloorPlan,
  PerimeterWall,
  RoomZone,
  SceneBuildOptions,
  ViewStyleMode,
} from '../types';
import { createSceneMaterials, inToM, SceneMaterialLibrary } from './materials';
import { distPointToSegment } from './walkCollision';

const CUTAWAY_WALL_IN = 42; // 42" waist-high dollhouse cutaway
const PERIMETER_CUTAWAY_IN = 44; // Just above 40" South frost-wall ledge
const DEFAULT_OPTIONS: SceneBuildOptions = {
  viewStyle: 'full',
  hideExteriorWalls: false,
  opacity: 1.0,
  showCeiling: true,
};

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

interface WallOpeningSpan {
  startDist: number;
  endDist: number;
  sillIn: number;
  headIn: number;
  kind: string;
  swing?: string;
  widthIn: number;
  heightIn: number;
  isExterior: boolean;
  label?: string;
  notes?: string;
}

interface CutawayWallParts {
  upperGroup: THREE.Group;
  cutawayCapGroup: THREE.Group;
  fullCapGroup: THREE.Group;
}

function createTracker() {
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const texs: THREE.Texture[] = [];
  return {
    trackGeo<T extends THREE.BufferGeometry>(g: T): T {
      geos.push(g);
      return g;
    },
    trackMat<T extends THREE.Material>(m: T): T {
      mats.push(m);
      return m;
    },
    trackTex<T extends THREE.Texture>(t: T): T {
      texs.push(t);
      return t;
    },
    dispose() {
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
      for (const t of texs) t.dispose();
    },
  };
}

function makeBox(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  castShadow = true,
  receiveShadow = true,
): THREE.Mesh {
  const mesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, h, d)), mat);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  return mesh;
}

function buildFootprintPolygon(
  walls: PerimeterWall[],
  boundsW: number,
  boundsH: number,
): [number, number][] {
  if (!walls || walls.length < 3) {
    return [
      [0, 0],
      [boundsW, 0],
      [boundsW, boundsH],
      [0, boundsH],
    ];
  }
  const remaining = walls.map((w) => ({ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 }));
  const first = remaining.shift()!;
  const poly: [number, number][] = [
    [first.x1, first.y1],
    [first.x2, first.y2],
  ];
  const tol = 6;
  let guard = 0;
  while (remaining.length > 0 && guard++ < 64) {
    const last = poly[poly.length - 1];
    let bestIdx = -1;
    let bestDist = Infinity;
    let flip = false;
    for (let i = 0; i < remaining.length; i++) {
      const s = remaining[i];
      const d1 = Math.hypot(s.x1 - last[0], s.y1 - last[1]);
      const d2 = Math.hypot(s.x2 - last[0], s.y2 - last[1]);
      if (d1 < bestDist) {
        bestDist = d1;
        bestIdx = i;
        flip = false;
      }
      if (d2 < bestDist) {
        bestDist = d2;
        bestIdx = i;
        flip = true;
      }
    }
    if (bestIdx < 0 || bestDist > 48) break;
    const seg = remaining.splice(bestIdx, 1)[0];
    const nextPt: [number, number] = flip ? [seg.x1, seg.y1] : [seg.x2, seg.y2];
    if (Math.hypot(nextPt[0] - poly[0][0], nextPt[1] - poly[0][1]) <= tol && remaining.length === 0) {
      break;
    }
    poly.push(nextPt);
  }
  if (poly.length < 3) {
    return [
      [0, 0],
      [boundsW, 0],
      [boundsW, boundsH],
      [0, boundsH],
    ];
  }
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    area2 += ax * by - bx * ay;
  }
  if (area2 < 0) poly.reverse();
  return poly;
}

function makeMeterFloorShape(polyIn: [number, number][]): THREE.Shape {
  const shape = new THREE.Shape();
  polyIn.forEach(([x, y], idx) => {
    const sx = inToM(x);
    const sy = -inToM(y);
    if (idx === 0) shape.moveTo(sx, sy);
    else shape.lineTo(sx, sy);
  });
  shape.closePath();
  return shape;
}

/**
 * Builds a high-craft segmented wall split around all windows/doors AND cleanly layered into:
 * - lowerGroup (0 .. cutHeightIn): always visible in Full, Cutaway, and X-Ray
 * - upperGroup (cutHeightIn .. heightIn): hidden cleanly in Cutaway (eliminating floating lintels & squashed hardware!)
 * - cutawayCapGroup (dark architectural cut-cap sitting flush at cutHeightIn): visible only in Cutaway
 * - fullCapGroup (top wall cap at heightIn): visible in Full / X-Ray
 */
function buildCraftedWall(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  mats: SceneMaterialLibrary,
  x1In: number,
  y1In: number,
  x2In: number,
  y2In: number,
  thicknessIn: number,
  heightIn: number,
  wallMat: THREE.Material,
  spans: WallOpeningSpan[],
  options: {
    isPerimeter: boolean;
    cutHeightIn: number;
    hasFrostLedge?: boolean;
    ledgeHeightIn?: number;
    ledgeDepthIn?: number;
    inwardSign?: number;
    isBarnDoorHint?: boolean;
  },
): { group: THREE.Group; parts: CutawayWallParts; blueprintGroup: THREE.Group } {
  const group = new THREE.Group();
  const lowerGroup = new THREE.Group();
  const upperGroup = new THREE.Group();
  const cutawayCapGroup = new THREE.Group();
  const fullCapGroup = new THREE.Group();
  group.add(lowerGroup, upperGroup, cutawayCapGroup, fullCapGroup);

  const blueprintGroup = new THREE.Group();

  const dx = x2In - x1In;
  const dy = y2In - y1In;
  const lenIn = Math.hypot(dx, dy);
  if (lenIn < 0.5) {
    return { group, parts: { upperGroup, cutawayCapGroup, fullCapGroup }, blueprintGroup };
  }

  const angle2D = Math.atan2(dy, dx);
  group.position.set(inToM(x1In), 0, inToM(y1In));
  group.rotation.y = -angle2D;

  blueprintGroup.position.set(inToM(x1In), 0, inToM(y1In));
  blueprintGroup.rotation.y = -angle2D;

  const thick = inToM(Math.max(thicknessIn, 3.5));
  const fullH = inToM(heightIn);
  const cutH = inToM(Math.min(heightIn, options.cutHeightIn));
  const len = inToM(lenIn);
  const baseboardH = inToM(4.5);
  const baseboardD = inToM(0.65);
  const capH = inToM(0.75);

  const sorted = spans
    .map((s) => ({
      ...s,
      startDist: Math.max(0, Math.min(lenIn, s.startDist)),
      endDist: Math.max(0, Math.min(lenIn, s.endDist)),
    }))
    .filter((s) => s.endDist - s.startDist > 2)
    .sort((a, b) => a.startDist - b.startDist);

  const cleanSpans: WallOpeningSpan[] = [];
  for (const s of sorted) {
    const prev = cleanSpans[cleanSpans.length - 1];
    if (prev && s.startDist < prev.endDist) s.startDist = prev.endDist;
    if (s.endDist - s.startDist > 2) cleanSpans.push(s);
  }

  const addBaseboards = (target: THREE.Group, segLen: number, midX: number) => {
    if (options.isPerimeter) {
      const sign = options.inwardSign ?? 1;
      const bb = makeBox(trackGeo, segLen, baseboardH, baseboardD, mats.baseboard, false, true);
      bb.position.set(midX, baseboardH * 0.5, sign * (thick * 0.5 + baseboardD * 0.46));
      target.add(bb);
    } else {
      for (const side of [-1, 1]) {
        const bb = makeBox(trackGeo, segLen, baseboardH, baseboardD * 0.85, mats.baseboard, false, true);
        bb.position.set(midX, baseboardH * 0.5, side * (thick * 0.5 + baseboardD * 0.38));
        target.add(bb);
      }
    }
  };

  const addSolidPier = (aIn: number, bIn: number) => {
    const segLenIn = bIn - aIn;
    if (segLenIn < 0.5) return;
    const segLen = inToM(segLenIn);
    const midX = inToM((aIn + bIn) * 0.5);

    // Lower pier (0 .. cutH)
    const lowerMesh = makeBox(trackGeo, segLen, cutH, thick, wallMat, true, true);
    lowerMesh.position.set(midX, cutH * 0.5, 0);
    lowerGroup.add(lowerMesh);
    addBaseboards(lowerGroup, segLen, midX);

    // Cutaway dark architectural cap at cutH
    const cutCap = makeBox(
      trackGeo,
      segLen + 0.004,
      capH,
      thick + 0.008,
      mats.cutawayCap,
      false,
      false,
    );
    cutCap.position.set(midX, cutH + capH * 0.5, 0);
    cutawayCapGroup.add(cutCap);

    // Upper pier (cutH .. fullH)
    const upperH = fullH - cutH;
    if (upperH > 0.01) {
      const upperMesh = makeBox(trackGeo, segLen, upperH, thick, wallMat, true, true);
      upperMesh.position.set(midX, cutH + upperH * 0.5, 0);
      upperGroup.add(upperMesh);
    }

    // Full-height top wall plate cap
    const topCap = makeBox(
      trackGeo,
      segLen + 0.002,
      capH * 0.7,
      thick + 0.004,
      mats.cutawayCap,
      false,
      false,
    );
    topCap.position.set(midX, fullH + capH * 0.35, 0);
    fullCapGroup.add(topCap);

    // Blueprint mode floor tape + subtle 16% glass silhouette
    const tapeMat = options.isPerimeter ? mats.blueprintPerimeterTape : mats.blueprintFloorTape;
    const tape = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(segLen, thick + inToM(0.8))),
      tapeMat,
    );
    tape.rotation.x = -Math.PI * 0.5;
    tape.position.set(midX, 0.014, 0);
    blueprintGroup.add(tape);

    if (!options.isPerimeter) {
      const silH = inToM(84);
      const glassSil = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(segLen, silH, thick * 0.55)),
        mats.blueprintGlassWall,
      );
      glassSil.position.set(midX, silH * 0.5, 0);
      blueprintGroup.add(glassSil);
    }
  };

  let cursor = 0;

  for (const span of cleanSpans) {
    if (span.startDist > cursor) {
      addSolidPier(cursor, span.startDist);
    }

    const opLenIn = span.endDist - span.startDist;
    const opLen = inToM(opLenIn);
    const midX = inToM((span.startDist + span.endDist) * 0.5);
    const sillH = inToM(Math.max(0, span.sillIn));
    const headH = inToM(Math.min(heightIn, span.headIn));

    // Below-sill apron wall (windows)
    if (sillH > 0.015) {
      const lowApronH = Math.min(sillH, cutH);
      const apron = makeBox(trackGeo, opLen, lowApronH, thick, wallMat, true, true);
      apron.position.set(midX, lowApronH * 0.5, 0);
      lowerGroup.add(apron);
      addBaseboards(lowerGroup, opLen, midX);

      // Cutaway cap on window apron
      const cutCap = makeBox(
        trackGeo,
        opLen + 0.004,
        capH,
        thick + 0.008,
        mats.cutawayCap,
        false,
        false,
      );
      cutCap.position.set(midX, lowApronH + capH * 0.5, 0);
      cutawayCapGroup.add(cutCap);

      if (sillH > cutH + 0.01) {
        const upApronH = sillH - cutH;
        const upApron = makeBox(trackGeo, opLen, upApronH, thick, wallMat, true, true);
        upApron.position.set(midX, cutH + upApronH * 0.5, 0);
        upperGroup.add(upApron);
      }

      // Blueprint window dashed/thin tape
      const winTape = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(opLen, inToM(2.2))),
        mats.blueprintPerimeterTape,
      );
      winTape.rotation.x = -Math.PI * 0.5;
      winTape.position.set(midX, 0.014, 0);
      blueprintGroup.add(winTape);
    }

    // Above-head lintel wall (belongs to upperGroup so it disappears cleanly in Cutaway!)
    const headerH = fullH - headH;
    if (headerH > 0.015) {
      const lintel = makeBox(trackGeo, opLen, headerH, thick, wallMat, true, true);
      lintel.position.set(midX, headH + headerH * 0.5, 0);
      upperGroup.add(lintel);

      const topCap = makeBox(
        trackGeo,
        opLen + 0.002,
        capH * 0.7,
        thick + 0.004,
        mats.cutawayCap,
        false,
        false,
      );
      topCap.position.set(midX, fullH + capH * 0.35, 0);
      fullCapGroup.add(topCap);
    }

    const opH = Math.max(0.05, headH - sillH);
    const frameT = inToM(2.1);
    const trimD = thick + inToM(1.3);

    if (span.isExterior && span.kind === 'sliding_door') {
      // Walkout 6ft Sliding Glass Door (split lower/upper for crisp cutaway too)
      const jambLowH = Math.min(opH, cutH);
      const jambL = makeBox(trackGeo, frameT, jambLowH, trimD, mats.windowFrame, false, true);
      jambL.position.set(midX - opLen * 0.5 + frameT * 0.5, jambLowH * 0.5, 0);
      const jambR = makeBox(trackGeo, frameT, jambLowH, trimD, mats.windowFrame, false, true);
      jambR.position.set(midX + opLen * 0.5 - frameT * 0.5, jambLowH * 0.5, 0);
      const threshold = makeBox(trackGeo, opLen, inToM(1.4), trimD, mats.applianceSteel, false, true);
      threshold.position.set(midX, inToM(0.7), 0);
      lowerGroup.add(jambL, jambR, threshold);

      // Upper door jambs, center stile, double glass panes, vertical handle
      const upJambH = Math.max(0.02, opH - jambLowH);
      const uJambL = makeBox(trackGeo, frameT, upJambH, trimD, mats.windowFrame, false, true);
      uJambL.position.set(midX - opLen * 0.5 + frameT * 0.5, jambLowH + upJambH * 0.5, 0);
      const uJambR = makeBox(trackGeo, frameT, upJambH, trimD, mats.windowFrame, false, true);
      uJambR.position.set(midX + opLen * 0.5 - frameT * 0.5, jambLowH + upJambH * 0.5, 0);
      const headJamb = makeBox(trackGeo, opLen, frameT, trimD, mats.windowFrame, false, true);
      headJamb.position.set(midX, headH - frameT * 0.5, 0);
      const centerStile = makeBox(trackGeo, frameT * 1.1, opH - frameT, inToM(2.8), mats.windowFrame, true, true);
      centerStile.position.set(midX, sillH + opH * 0.5, 0);

      const paneW = opLen * 0.48;
      const pane1 = makeBox(trackGeo, paneW, opH - frameT * 1.4, inToM(0.55), mats.windowGlass, false, false);
      pane1.position.set(midX - paneW * 0.5, sillH + opH * 0.5, -inToM(0.9));
      const pane2 = makeBox(trackGeo, paneW, opH - frameT * 1.4, inToM(0.55), mats.windowGlass, false, false);
      pane2.position.set(midX + paneW * 0.5, sillH + opH * 0.5, inToM(0.9));
      const handle = makeBox(trackGeo, inToM(1.0), inToM(10), inToM(2.2), mats.doorHardware, false, false);
      handle.position.set(midX + inToM(4), sillH + inToM(39), inToM(2.1));
      upperGroup.add(uJambL, uJambR, headJamb, centerStile, pane1, pane2, handle);
    } else if (span.isExterior) {
      // Exterior Basement Daylight Window (belongs to upperGroup above sill so cutaway stays crisp)
      const jambL = makeBox(trackGeo, frameT, opH, trimD, mats.windowFrame, false, true);
      jambL.position.set(midX - opLen * 0.5 + frameT * 0.5, sillH + opH * 0.5, 0);
      const jambR = makeBox(trackGeo, frameT, opH, trimD, mats.windowFrame, false, true);
      jambR.position.set(midX + opLen * 0.5 - frameT * 0.5, sillH + opH * 0.5, 0);
      const headF = makeBox(trackGeo, opLen, frameT, trimD, mats.windowFrame, false, true);
      headF.position.set(midX, headH - frameT * 0.5, 0);
      const sillF = makeBox(trackGeo, opLen + inToM(2.5), frameT * 0.9, trimD + inToM(2.2), mats.windowFrame, false, true);
      sillF.position.set(midX, sillH + frameT * 0.4, 0);
      const mullion = makeBox(trackGeo, inToM(1.4), opH - frameT * 1.5, inToM(1.6), mats.windowFrame, false, false);
      mullion.position.set(midX, sillH + opH * 0.5, 0);
      const glass = makeBox(trackGeo, opLen - frameT * 1.6, opH - frameT * 1.6, inToM(0.5), mats.windowGlass, false, false);
      glass.position.set(midX, sillH + opH * 0.5, 0);
      upperGroup.add(jambL, jambR, headF, sillF, mullion, glass);
    } else {
      // Interior Doors & Cased Openings
      const casingW = inToM(1.7);
      const casingD = thick + inToM(1.0);
      const lowJambH = Math.min(opH, cutH);

      // Lower jambs (visible in Cutaway & Full)
      const lJambL = makeBox(trackGeo, casingW, lowJambH, casingD, mats.baseboard, false, true);
      lJambL.position.set(midX - opLen * 0.5 + casingW * 0.5, lowJambH * 0.5, 0);
      const lJambR = makeBox(trackGeo, casingW, lowJambH, casingD, mats.baseboard, false, true);
      lJambR.position.set(midX + opLen * 0.5 - casingW * 0.5, lowJambH * 0.5, 0);
      lowerGroup.add(lJambL, lJambR);

      // Upper jambs + top header casing (only in Full / X-Ray)
      if (opH > lowJambH + 0.01) {
        const uH = opH - lowJambH;
        const uJambL = makeBox(trackGeo, casingW, uH, casingD, mats.baseboard, false, true);
        uJambL.position.set(midX - opLen * 0.5 + casingW * 0.5, lowJambH + uH * 0.5, 0);
        const uJambR = makeBox(trackGeo, casingW, uH, casingD, mats.baseboard, false, true);
        uJambR.position.set(midX + opLen * 0.5 - casingW * 0.5, lowJambH + uH * 0.5, 0);
        const jambT = makeBox(trackGeo, opLen + inToM(1.5), casingW * 1.15, casingD, mats.baseboard, false, true);
        jambT.position.set(midX, opH - casingW * 0.5, 0);
        upperGroup.add(uJambL, uJambR, jambT);
      }

      const doorT = inToM(1.65);
      const leafH = opH - casingW;
      const clearW = Math.max(0.15, opLen - casingW * 2);

      const addBlueprintSwingArc = (hingeX: number, radius: number, swingDir: number) => {
        const arcPts: THREE.Vector3[] = [];
        const steps = 18;
        for (let k = 0; k <= steps; k++) {
          const a = (k / steps) * (Math.PI * 0.5) * -swingDir;
          arcPts.push(new THREE.Vector3(hingeX + Math.cos(a) * radius, 0.018, Math.sin(a) * radius));
        }
        const arcGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(arcPts));
        blueprintGroup.add(new THREE.Line(arcGeo, mats.blueprintSwingArc));
        // Subtle door leaf indicator line in blueprint mode
        const leafLineGeo = trackGeo(
          new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(hingeX, 0.018, 0),
            new THREE.Vector3(hingeX, 0.018, -swingDir * radius),
          ]),
        );
        blueprintGroup.add(new THREE.Line(leafLineGeo, mats.blueprintSwingArc));
      };

      const isFrench =
        span.kind === 'double_door' &&
        (span.widthIn >= 44 || (span.notes ?? '').toLowerCase().includes('french'));

      if (span.kind === 'double_door') {
        const leafW = clearW * 0.5 - inToM(0.2);
        for (const side of [-1, 1]) {
          const pivot = new THREE.Group();
          pivot.position.set(midX + side * (opLen * 0.5 - casingW), 0, 0);
          pivot.rotation.y = side * degToRad(-24);

          if (isFrench) {
            // Architectural French Glass Mullioned Double Doors (matte-black or slim frame + 2x4 glass lites)
            const stileW = inToM(3.0);
            const railH = inToM(3.6);
            const botRailH = inToM(8.5);
            const leafG = new THREE.Group();
            leafG.position.set(-side * leafW * 0.5, 0, 0);

            const outerStile = makeBox(trackGeo, stileW, leafH, doorT, mats.frenchDoorFrame, true, true);
            outerStile.position.set(side * (leafW * 0.5 - stileW * 0.5), leafH * 0.5, 0);
            const innerStile = makeBox(trackGeo, stileW, leafH, doorT, mats.frenchDoorFrame, true, true);
            innerStile.position.set(-side * (leafW * 0.5 - stileW * 0.5), leafH * 0.5, 0);
            const topRail = makeBox(trackGeo, leafW, railH, doorT, mats.frenchDoorFrame, true, true);
            topRail.position.set(0, leafH - railH * 0.5, 0);
            const botRail = makeBox(trackGeo, leafW, botRailH, doorT, mats.frenchDoorFrame, true, true);
            botRail.position.set(0, botRailH * 0.5, 0);

            const glassH = leafH - railH - botRailH;
            const glassW = Math.max(0.05, leafW - stileW * 2);
            const glassPane = makeBox(
              trackGeo,
              glassW,
              glassH,
              inToM(0.35),
              mats.frenchGlass,
              false,
              false,
            );
            glassPane.position.set(0, botRailH + glassH * 0.5, 0);
            leafG.add(outerStile, innerStile, topRail, botRail, glassPane);

            // Slim horizontal muntins (3 bars -> 4 stacked glass lites per leaf!)
            for (let m = 1; m <= 3; m++) {
              const bar = makeBox(trackGeo, glassW, inToM(0.9), inToM(1.1), mats.frenchDoorFrame, false, false);
              bar.position.set(0, botRailH + (m / 4) * glassH, 0);
              leafG.add(bar);
            }
            // Center vertical muntin
            const vBar = makeBox(trackGeo, inToM(0.9), glassH, inToM(1.1), mats.frenchDoorFrame, false, false);
            vBar.position.set(0, botRailH + glassH * 0.5, 0);
            leafG.add(vBar);

            // Brushed brass vertical pull handle
            const pull = makeBox(trackGeo, inToM(0.7), inToM(11), inToM(2.6), mats.brassHardware, false, false);
            pull.position.set(-side * (leafW * 0.5 - stileW * 0.55), inToM(38), 0);
            leafG.add(pull);

            pivot.add(leafG);
          } else {
            // Double shaker closet doors
            const leaf = makeBox(trackGeo, leafW, leafH, doorT, mats.interiorDoor, true, true);
            leaf.position.set(-side * leafW * 0.5, leafH * 0.5, 0);
            const knob = makeBox(trackGeo, inToM(1.2), inToM(5), inToM(2.6), mats.doorHardware, false, false);
            knob.position.set(-side * (leafW - inToM(2.6)), inToM(36), 0);
            pivot.add(leaf, knob);
          }
          upperGroup.add(pivot);
          addBlueprintSwingArc(midX + side * (opLen * 0.5 - casingW), leafW, side);
        }
      } else if (span.kind === 'bifold') {
        const leafW = clearW * 0.48;
        const l1 = makeBox(trackGeo, leafW, leafH, doorT * 0.85, mats.interiorDoor, true, true);
        l1.position.set(midX - leafW * 0.52, leafH * 0.5, inToM(1.4));
        l1.rotation.y = degToRad(18);
        const l2 = makeBox(trackGeo, leafW, leafH, doorT * 0.85, mats.interiorDoor, true, true);
        l2.position.set(midX + leafW * 0.52, leafH * 0.5, inToM(1.4));
        l2.rotation.y = degToRad(-18);
        upperGroup.add(l1, l2);
      } else if (span.kind === 'pocket_door') {
        if (options.isBarnDoorHint) {
          // Architectural Sliding Barn Door with Matte-Black Overhead Rail Track + Spoked Rollers!
          const barnW = opLen + inToM(3);
          const barnH = opH + inToM(1.5);
          const offsetZ = thick * 0.5 + inToM(1.6);
          // Slide partially open so user can clearly see doorway & barn door detail!
          const slideX = midX - opLen * 0.45;
          const trackLen = opLen * 2.15;

          const railBar = makeBox(
            trackGeo,
            trackLen,
            inToM(1.8),
            inToM(0.55),
            mats.barnTrackBlack,
            true,
            true,
          );
          railBar.position.set(midX - opLen * 0.3, opH + inToM(4.2), offsetZ - inToM(0.4));

          const leaf = makeBox(trackGeo, barnW, barnH, inToM(1.6), mats.barnDoorWood, true, true);
          leaf.position.set(slideX, barnH * 0.5 + inToM(0.5), offsetZ);

          // Cross-brace architectural stiles on barn door
          const midBrace = makeBox(trackGeo, barnW * 0.92, inToM(4.2), inToM(2.0), mats.mantelWood, false, true);
          midBrace.position.set(slideX, inToM(38), offsetZ);

          // Twin roller straps & wheels riding on the overhead black steel rail
          for (const rx of [-0.34, 0.34]) {
            const strap = makeBox(trackGeo, inToM(1.8), inToM(8.5), inToM(2.1), mats.barnTrackBlack, false, false);
            strap.position.set(slideX + rx * barnW, barnH - inToM(1.5), offsetZ);
            const wheel = new THREE.Mesh(
              trackGeo(new THREE.CylinderGeometry(inToM(1.7), inToM(1.7), inToM(0.9), 16)),
              mats.barnTrackBlack,
            );
            wheel.rotation.x = Math.PI * 0.5;
            wheel.position.set(slideX + rx * barnW, opH + inToM(4.2), offsetZ + inToM(0.3));
            upperGroup.add(strap, wheel);
          }

          // Matte-black bar pull
          const pull = makeBox(trackGeo, inToM(1.0), inToM(10), inToM(2.4), mats.barnTrackBlack, false, false);
          pull.position.set(slideX + barnW * 0.38, inToM(38), offsetZ + inToM(1.2));

          upperGroup.add(railBar, leaf, midBrace, pull);
        } else {
          // Clean partially-open solid-core pocket door
          const leafW = clearW * 0.52;
          const leaf = makeBox(trackGeo, leafW, leafH, doorT * 0.9, mats.interiorDoor, true, true);
          leaf.position.set(midX - (clearW * 0.5 - leafW * 0.5), leafH * 0.5, 0);
          upperGroup.add(leaf);
        }
      } else if (span.kind !== 'cased_opening') {
        // Paneled solid-core hinged interior door + matte-black architectural lever handle
        const leafW = clearW;
        const swingDir = span.swing === 'left' ? -1 : 1;
        const pivot = new THREE.Group();
        pivot.position.set(midX - leafW * 0.5, 0, 0);
        pivot.rotation.y = swingDir * degToRad(24);

        const leaf = makeBox(trackGeo, leafW, leafH, doorT, mats.interiorDoor, true, true);
        leaf.position.set(leafW * 0.5, leafH * 0.5, 0);

        // Subtle shaker 2-panel relief on both faces
        const pW = leafW * 0.68;
        const upperRecess = makeBox(trackGeo, pW, leafH * 0.34, doorT + inToM(0.18), mats.cabinetRecess, false, true);
        upperRecess.position.set(leafW * 0.5, leafH * 0.72, 0);
        const lowerRecess = makeBox(trackGeo, pW, leafH * 0.3, doorT + inToM(0.18), mats.cabinetRecess, false, true);
        lowerRecess.position.set(leafW * 0.5, leafH * 0.28, 0);

        // Lever handle + rose plate
        const rose = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(inToM(1.3), inToM(1.3), doorT + inToM(0.7), 12)),
          mats.doorHardware,
        );
        rose.rotation.x = Math.PI * 0.5;
        rose.position.set(leafW - inToM(3.0), inToM(36), 0);
        const lever = makeBox(trackGeo, inToM(4.4), inToM(0.8), doorT + inToM(3.0), mats.doorHardware, false, false);
        lever.position.set(leafW - inToM(4.8), inToM(36), 0);

        pivot.add(leaf, upperRecess, lowerRecess, rose, lever);
        upperGroup.add(pivot);

        // Subtle floor swing arc (always visible in Full/Cutaway + bright amber in Blueprint!)
        const arcPts: THREE.Vector3[] = [];
        const steps = 16;
        for (let k = 0; k <= steps; k++) {
          const a = (k / steps) * (Math.PI * 0.5) * -swingDir;
          arcPts.push(
            new THREE.Vector3(midX - leafW * 0.5 + Math.cos(a) * leafW, 0.012, Math.sin(a) * leafW),
          );
        }
        const arcGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(arcPts));
        lowerGroup.add(new THREE.Line(arcGeo, mats.doorSwingArc));
        addBlueprintSwingArc(midX - leafW * 0.5, leafW, swingDir);
      }
    }

    cursor = span.endDist;
  }

  if (cursor < lenIn) {
    addSolidPier(cursor, lenIn);
  }

  // Half-height South Window Wall Frost-Wall Drywall Ledge (40" high x 6" deep)
  if (options.isPerimeter && options.hasFrostLedge) {
    const ledgeH = inToM(options.ledgeHeightIn ?? 40);
    const ledgeD = inToM(options.ledgeDepthIn ?? 6);
    const sign = options.inwardSign ?? 1;
    const ledge = makeBox(trackGeo, len, ledgeH, ledgeD, mats.perimeterDrywall, true, true);
    ledge.position.set(len * 0.5, ledgeH * 0.5, sign * (thick * 0.5 + ledgeD * 0.5));
    const ledgeCap = makeBox(trackGeo, len, inToM(1.1), ledgeD + inToM(0.75), mats.baseboard, false, true);
    ledgeCap.position.set(len * 0.5, ledgeH + inToM(0.5), sign * (thick * 0.5 + ledgeD * 0.5));
    const ledgeBb = makeBox(trackGeo, len, baseboardH, baseboardD, mats.baseboard, false, true);
    ledgeBb.position.set(len * 0.5, baseboardH * 0.5, sign * (thick * 0.5 + ledgeD + baseboardD * 0.42));
    lowerGroup.add(ledge, ledgeCap, ledgeBb);
  }

  return { group, parts: { upperGroup, cutawayCapGroup, fullCapGroup }, blueprintGroup };
}

function buildFireplace(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  mats: SceneMaterialLibrary,
  xIn: number,
  yIn: number,
  widthIn: number,
  depthIn: number,
  heightIn: number,
  rotationDeg: number,
): THREE.Group {
  const g = new THREE.Group();
  g.position.set(inToM(xIn), 0, inToM(yIn));
  g.rotation.y = -degToRad(rotationDeg);

  const w = inToM(widthIn);
  const d = inToM(depthIn);
  const h = inToM(heightIn);

  // Raised stone hearth bench
  const hearth = makeBox(trackGeo, w + inToM(8), inToM(3.2), d + inToM(10), mats.stoneFireplace, true, true);
  hearth.position.set(0, inToM(1.6), inToM(4));
  g.add(hearth);

  // Full-height stacked-stone chimney breast
  const stoneBody = makeBox(trackGeo, w, h, d, mats.stoneFireplace, true, true);
  stoneBody.position.set(0, h * 0.5, 0);
  g.add(stoneBody);

  // Steel-framed recessed firebox + warm glowing amber embers & stylized logs
  const fbW = w * 0.58;
  const fbH = inToM(30);
  const surround = makeBox(trackGeo, fbW + inToM(4), fbH + inToM(4), inToM(1.8), mats.steelBeam, false, true);
  surround.position.set(0, inToM(19), d * 0.5 + inToM(0.15));
  const firebox = makeBox(trackGeo, fbW, fbH, inToM(2.2), mats.fireboxDark, false, false);
  firebox.position.set(0, inToM(19), d * 0.5 + inToM(0.35));
  const emberBed = makeBox(trackGeo, fbW * 0.78, inToM(3.8), inToM(1.8), mats.emberGlow, false, false);
  emberBed.position.set(0, inToM(8.5), d * 0.5 + inToM(0.8));
  const emberFlame = makeBox(trackGeo, fbW * 0.54, inToM(6.2), inToM(1.0), mats.emberGlow, false, false);
  emberFlame.position.set(0, inToM(12.2), d * 0.5 + inToM(0.85));
  g.add(surround, firebox, emberBed, emberFlame);

  // Deep smoked-walnut timber mantel beam at z=54" + sculpted corbels
  const mantelW = w * 1.1;
  const mantelH = inToM(6.5);
  const mantelD = inToM(10.0);
  const mantel = makeBox(trackGeo, mantelW, mantelH, mantelD, mats.mantelWood, true, true);
  mantel.position.set(0, inToM(54), d * 0.5 + mantelD * 0.42);
  g.add(mantel);

  for (const side of [-1, 1]) {
    const corbel = makeBox(trackGeo, inToM(6.2), inToM(10.5), inToM(7.5), mats.mantelWood, true, true);
    corbel.position.set(side * (w * 0.35), inToM(45.5), d * 0.5 + inToM(3.5));
    g.add(corbel);
  }

  return g;
}

function buildCentralStaircase(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  mats: SceneMaterialLibrary,
  shell: BasementShell,
): THREE.Group {
  const g = new THREE.Group();
  const s = shell.stairs;
  if (!s) return g;

  const joistH = shell.bounds?.slabToJoistHeight ?? 108;
  const w = inToM(s.width || 53);
  const len = inToM(s.height || 142);
  const totalRise = inToM(joistH);
  const cx = inToM(s.x + (s.width || 53) * 0.5);
  const northZ = inToM(s.y);
  const southZ = inToM(s.y + (s.height || 142));

  // 14 solid European oak treads (15 code-compliant 7.2" risers up to upper floor) + crisp white risers
  const numSteps = 14;
  const stepRun = len / numSteps;
  const stepRise = totalRise / (numSteps + 1);
  const treadW = w - inToM(0.2);
  const nosingIn = 1.0;

  for (let i = 0; i < numSteps; i++) {
    const stepFrontZ = northZ + i * stepRun;
    const treadDepth = stepRun + inToM(nosingIn) - inToM(0.15);
    const treadCenterZ = stepFrontZ - inToM(nosingIn) + treadDepth * 0.5;
    const treadY = (i + 1) * stepRise;
    const tread = makeBox(trackGeo, treadW, inToM(1.5), treadDepth, mats.woodTread, true, true);
    tread.position.set(cx, treadY - inToM(0.75), treadCenterZ);
    const riser = makeBox(trackGeo, treadW - inToM(0.6), stepRise, inToM(1.0), mats.baseboard, false, true);
    riser.position.set(cx, treadY - stepRise * 0.5, stepFrontZ + inToM(0.5));
    g.add(tread, riser);
  }

  // Enclosed under-stair storage cheek walls + South end wall (strictly non-overlapping seams)
  const encStartFrac = 0.28;
  const encLen = len * (1 - encStartFrac) - inToM(0.1);
  const encCenterZ = southZ - inToM(0.1) - encLen * 0.5;
  const encWallH = totalRise - inToM(0.2);
  const wallT = inToM(4.5);

  const westCheek = makeBox(trackGeo, wallT, encWallH, encLen, mats.perimeterDrywall, true, true);
  westCheek.position.set(cx - w * 0.5 - wallT * 0.5, encWallH * 0.5, encCenterZ);
  const eastCheek = makeBox(trackGeo, wallT, encWallH, encLen, mats.perimeterDrywall, true, true);
  eastCheek.position.set(cx + w * 0.5 + wallT * 0.5, encWallH * 0.5, encCenterZ);
  const southWall = makeBox(trackGeo, w + wallT * 2, totalRise, wallT, mats.perimeterDrywall, true, true);
  southWall.position.set(cx, totalRise * 0.5, southZ + wallT * 0.5);
  g.add(westCheek, eastCheek, southWall);

  const bbH = inToM(4.5);
  const southBb = makeBox(trackGeo, w + wallT * 2 + 0.01, bbH, inToM(0.8), mats.baseboard, false, true);
  southBb.position.set(cx, bbH * 0.5, southZ + wallT + inToM(0.42));
  g.add(southBb);

  // Existing dark-gray 6-panel Under-Stair Storage Door on SOUTH face
  const doorSpec = s.existingUnderStairDoor;
  const doorW = inToM(doorSpec?.width ?? 30);
  const doorH = inToM(doorSpec?.height ?? 78);
  const doorX = doorSpec ? inToM(doorSpec.x) : cx;
  const doorZ = southZ + wallT + inToM(0.68);

  const trim = makeBox(trackGeo, doorW + inToM(4.8), doorH + inToM(2.6), inToM(1.3), mats.baseboard, false, true);
  trim.position.set(doorX, (doorH + inToM(2.6)) * 0.5, doorZ);
  const doorPanel = makeBox(trackGeo, doorW, doorH, inToM(1.8), mats.underStairDoor, true, true);
  doorPanel.position.set(doorX, doorH * 0.5, doorZ + inToM(0.32));
  const doorKnob = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(inToM(1.25), 12, 10)),
    mats.chromeHardware,
  );
  doorKnob.position.set(doorX - doorW * 0.36, inToM(36), doorZ + inToM(1.9));
  g.add(trim, doorPanel, doorKnob);

  // Walnut newel post, handrail, and matte-black wrought-iron balusters on open lower flight
  const newelH = inToM(43);
  const newelW = inToM(4.4);
  const westNewel = makeBox(trackGeo, newelW, newelH, newelW, mats.walnutWood, true, true);
  westNewel.position.set(cx - w * 0.5, newelH * 0.5, northZ + inToM(3));
  const newelCap = makeBox(trackGeo, newelW + inToM(1.2), inToM(1.4), newelW + inToM(1.2), mats.walnutWood, false, true);
  newelCap.position.set(cx - w * 0.5, newelH + inToM(0.7), northZ + inToM(3));
  g.add(westNewel, newelCap);

  const railStartY = inToM(36);
  const railEndY = totalRise * 0.55 + inToM(36);
  const railRun = len * 0.55;
  const railLen = Math.hypot(railRun, railEndY - railStartY);
  const railAngle = Math.atan2(railEndY - railStartY, railRun);

  const rail = makeBox(trackGeo, inToM(2.8), inToM(2.2), railLen, mats.walnutWood, true, true);
  rail.position.set(cx - w * 0.5, (railStartY + railEndY) * 0.5, northZ + railRun * 0.5);
  rail.rotation.x = -railAngle;
  g.add(rail);

  const balusterCount = 13;
  for (let b = 1; b < balusterCount; b++) {
    const frac = b / balusterCount;
    const bz = northZ + frac * railRun;
    const treadY = frac * totalRise * 0.55;
    const topY = railStartY + frac * (railEndY - railStartY);
    const bh = Math.max(0.08, topY - treadY);
    const bal = makeBox(trackGeo, inToM(0.7), bh, inToM(0.7), mats.ironBaluster, false, false);
    bal.position.set(cx - w * 0.5, treadY + bh * 0.5, bz);
    g.add(bal);
  }

  return g;
}

function buildOverheadObstruction(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  mats: SceneMaterialLibrary,
  obs: CeilingObstruction,
  joistHeightIn: number,
  mode: 'soffit' | 'exposed' | 'xray',
): THREE.Group {
  const g = new THREE.Group();
  const dx = obs.x2 - obs.x1;
  const dy = obs.y2 - obs.y1;
  const lenIn = Math.hypot(dx, dy);
  if (lenIn < 1) return g;

  const angle2D = Math.atan2(dy, dx);
  const len = inToM(lenIn);
  const width = inToM(obs.width || 8);
  const drop = inToM(Math.max(4, obs.dropBelowJoists || joistHeightIn - (obs.bottomHeightFromSlab ?? 98)));
  const topY = inToM(joistHeightIn);

  g.position.set(inToM((obs.x1 + obs.x2) * 0.5), topY - drop * 0.5, inToM((obs.y1 + obs.y2) * 0.5));
  g.rotation.y = -angle2D;

  if (mode === 'soffit') {
    const soffit = makeBox(
      trackGeo,
      len,
      drop + inToM(1.0),
      width + inToM(2.2),
      mats.soffitDrywall,
      false,
      true,
    );
    g.add(soffit);
  } else if (obs.kind === 'hvac_trunk') {
    const mat = mode === 'xray' ? mats.xrayHvacSolid : mats.galvanizedMetal;
    const geo = trackGeo(new THREE.BoxGeometry(len, drop, width));
    const duct = new THREE.Mesh(geo, mat);
    duct.castShadow = mode !== 'xray';
    duct.receiveShadow = mode !== 'xray';
    g.add(duct);
    if (mode === 'xray') {
      g.add(new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(geo)), mats.xrayErvEdge));
    }
  } else {
    const mat = mode === 'xray' ? mats.xrayBeamSolid : mats.steelBeam;
    const flangeT = inToM(0.85);
    const webT = inToM(0.7);
    const topFlange = makeBox(trackGeo, len, flangeT, width, mat, mode !== 'xray', mode !== 'xray');
    topFlange.position.y = drop * 0.5 - flangeT * 0.5;
    const botFlange = makeBox(trackGeo, len, flangeT, width, mat, mode !== 'xray', mode !== 'xray');
    botFlange.position.y = -drop * 0.5 + flangeT * 0.5;
    const web = makeBox(trackGeo, len, drop - flangeT * 2, webT, mat, mode !== 'xray', mode !== 'xray');
    g.add(topFlange, botFlange, web);
  }

  return g;
}

function buildMepSystems(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  mats: SceneMaterialLibrary,
  shell: BasementShell,
  plan: FloorPlan,
): { mepGroup: THREE.Group; xrayMepGroup: THREE.Group } {
  const mepGroup = new THREE.Group();
  const xrayMepGroup = new THREE.Group();
  const mep = shell.mep;
  if (!mep) return { mepGroup, xrayMepGroup };

  const joistH = shell.bounds?.slabToJoistHeight ?? 108;

  // 1. 96% AFUE Gas Furnace + Vertical Plenum + Bypass Humidifier
  if (mep.furnace) {
    const f = mep.furnace;
    const fg = new THREE.Group();
    fg.position.set(inToM(f.x), 0, inToM(f.y));
    fg.rotation.y = -degToRad(f.rotationDeg ?? 0);
    const w = inToM(f.width ?? 24);
    const d = inToM(f.depth ?? 29);
    const cabH = inToM(f.height ?? 56);
    const plenumH = Math.max(0.15, inToM(joistH) - cabH);

    const cabinet = makeBox(trackGeo, w, cabH, d, mats.applianceSteel, true, true);
    cabinet.position.y = cabH * 0.5;
    const plenum = makeBox(trackGeo, w * 0.92, plenumH, d * 0.9, mats.galvanizedMetal, true, true);
    plenum.position.y = cabH + plenumH * 0.5;
    const returnDrop = makeBox(trackGeo, inToM(11), inToM(joistH * 0.95), d * 0.85, mats.galvanizedMetal, true, true);
    returnDrop.position.set(w * 0.5 + inToM(6), inToM(joistH * 0.475), 0);
    const hum = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(5), inToM(5), inToM(14), 16)),
      mats.galvanizedMetal,
    );
    hum.rotation.z = Math.PI * 0.5;
    hum.position.set(inToM(4), inToM(54), d * 0.5 + inToM(4));
    fg.add(cabinet, plenum, returnDrop, hum);
    mepGroup.add(fg);
  }

  // 2. 50-gal Power-Vent Gas Water Heater
  if (mep.waterHeater) {
    const wh = mep.waterHeater;
    const whG = new THREE.Group();
    whG.position.set(inToM(wh.x), 0, inToM(wh.y));
    const r = inToM((wh.diameter ?? wh.width ?? 28) * 0.5);
    const h = inToM(wh.height ?? 60);

    const tank = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(r, r, h, 24)), mats.applianceWhite);
    tank.position.y = h * 0.5;
    tank.castShadow = true;
    tank.receiveShadow = true;
    const blower = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(r * 0.36, r * 0.4, inToM(10), 16)),
      mats.applianceDark,
    );
    blower.position.y = h + inToM(5);
    const flueH = Math.max(0.1, inToM(joistH) - (h + inToM(10)));
    const flue = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(1.5), inToM(1.5), flueH, 10)),
      mats.applianceWhite,
    );
    flue.position.y = h + inToM(10) + flueH * 0.5;
    whG.add(tank, blower, flue);
    mepGroup.add(whG);
  }

  // 3. Elevated 6'-6" Walk-Under Broan ERV + Translucent Cyan Walk-Under Zone
  if (mep.erv) {
    const erv = mep.erv;
    const eg = new THREE.Group();
    eg.position.set(inToM(erv.x), 0, inToM(erv.y));
    eg.rotation.y = -degToRad(erv.rotationDeg ?? 0);

    const w = inToM(erv.width ?? 24);
    const d = inToM(erv.depth ?? 22);
    const zBot = inToM(erv.zBottom ?? 78);
    const zTop = inToM(erv.zTop ?? 98);
    const boxH = Math.max(0.15, zTop - zBot);

    const unit = makeBox(trackGeo, w, boxH, d, mats.ervHousing, true, true);
    unit.position.y = zBot + boxH * 0.5;
    eg.add(unit);

    const rodH = Math.max(0.05, inToM(joistH) - zTop);
    for (const sx of [-0.42, 0.42]) {
      for (const sz of [-0.42, 0.42]) {
        const rod = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(0.008, 0.008, rodH, 6)),
          mats.ironBaluster,
        );
        rod.position.set(sx * w, zTop + rodH * 0.5, sz * d);
        eg.add(rod);
      }
    }
    for (const sx of [-0.25, 0.25]) {
      const collar = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(inToM(3), inToM(3), inToM(8), 12)),
        mats.galvanizedMetal,
      );
      collar.position.set(sx * w, zTop + inToM(4), 0);
      eg.add(collar);
    }
    mepGroup.add(eg);

    // Translucent cyan 6'-6" walk-under clearance volume (shown in X-Ray mode!)
    if (erv.walkUnderClear !== false) {
      const zoneG = new THREE.Group();
      zoneG.position.copy(eg.position);
      zoneG.rotation.copy(eg.rotation);
      const geo = trackGeo(new THREE.BoxGeometry(w, zBot, d));
      const zoneMesh = new THREE.Mesh(geo, mats.xrayErvZone);
      zoneMesh.position.y = zBot * 0.5;
      const zoneEdge = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(geo)), mats.xrayErvEdge);
      zoneEdge.position.y = zBot * 0.5;
      zoneG.add(zoneMesh, zoneEdge);
      xrayMepGroup.add(zoneG);
    }
  }

  // 4. Main 150A Eaton Breaker Panel + NEC 36"x30"x78" Working Clearance Box (X-Ray)
  if (mep.mainPanel) {
    const mp = mep.mainPanel;
    const pg = new THREE.Group();
    pg.position.set(inToM(mp.x), 0, inToM(mp.y));
    pg.rotation.y = -degToRad(mp.rotationDeg ?? 0);
    const pw = inToM(mp.width ?? 16);
    const pd = inToM(mp.depth ?? 6);
    const ph = inToM(mp.height ?? 38);
    const box = makeBox(trackGeo, pw, ph, pd, mats.breakerPanel, true, true);
    box.position.y = inToM(52);
    pg.add(box);
    mepGroup.add(pg);

    const clearH = inToM(78);
    if (mp.necClearanceBox) {
      const nb = mp.necClearanceBox;
      const cw = inToM(nb.width);
      const cd = inToM(nb.height);
      const cx = inToM(nb.x + nb.width * 0.5);
      const cz = inToM(nb.y + nb.height * 0.5);
      const geo = trackGeo(new THREE.BoxGeometry(cw, clearH, cd));
      const clearMesh = new THREE.Mesh(geo, mats.xrayNecZone);
      clearMesh.position.set(cx, clearH * 0.5, cz);
      const edges = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(geo)), mats.xrayNecEdge);
      edges.position.copy(clearMesh.position);
      xrayMepGroup.add(clearMesh, edges);
    }
  }

  // 5. Sump Pump Pit & PVC Discharge Pipe
  if (mep.sumpPump) {
    const sp = mep.sumpPump;
    const sg = new THREE.Group();
    sg.position.set(inToM(sp.x), 0, inToM(sp.y));
    const r = inToM((sp.diameter ?? sp.width ?? 20) * 0.5);
    const lid = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(r, r, inToM(2), 20)), mats.sumpLid);
    lid.position.y = inToM(1);
    const pipeH = inToM(joistH - 4);
    const pipe = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(1.2), inToM(1.2), pipeH, 10)),
      mats.applianceWhite,
    );
    pipe.position.y = pipeH * 0.5;
    sg.add(lid, pipe);
    mepGroup.add(sg);
  }

  // 6. Main Water Meter & Brass Quarter-Turn Shutoff Valve
  if (mep.waterMeterShutoff) {
    const wm = mep.waterMeterShutoff;
    const wg = new THREE.Group();
    wg.position.set(inToM(wm.x), 0, inToM(wm.y));
    wg.rotation.y = -degToRad(wm.rotationDeg ?? 0);
    const riser = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(0.9), inToM(0.9), inToM(28), 10)),
      mats.waterShutoffBrass,
    );
    riser.position.y = inToM(14);
    const meter = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(3), inToM(3), inToM(5), 14)),
      mats.applianceDark,
    );
    meter.position.y = inToM(18);
    const valveHandle = makeBox(trackGeo, inToM(5), inToM(0.9), inToM(1.2), mats.waterShutoffBrass, false, false);
    valveHandle.position.set(inToM(2.2), inToM(24), 0);
    wg.add(riser, meter, valveHandle);
    mepGroup.add(wg);
  }

  // 7. 100A Subpanel + NEC Box + Overhead EMT Feeder Conduit (in X-Ray)
  const planSub = (plan.fixtures ?? []).find((f) => f.kind === 'subpanel');
  const candSub =
    (mep.candidateSubpanels ?? []).find((c) => c.recommended) ?? mep.candidateSubpanels?.[0];
  const targetSub = planSub
    ? { x: planSub.x, y: planSub.y, rot: planSub.rotationDeg ?? 270 }
    : candSub
      ? { x: candSub.x, y: candSub.y, rot: candSub.rotationDeg ?? 270 }
      : null;

  if (targetSub) {
    if (!planSub) {
      const subMesh = makeBox(trackGeo, inToM(14.5), inToM(32), inToM(4.5), mats.subpanelBox, true, true);
      subMesh.position.set(inToM(targetSub.x), inToM(54), inToM(targetSub.y));
      subMesh.rotation.y = -degToRad(targetSub.rot);
      mepGroup.add(subMesh);
    }

    // NEC 36"x30"x78" clearance box in front of subpanel in X-Ray mode
    const clearH = inToM(78);
    const subRad = degToRad(targetSub.rot);
    // Panel front projects along local +Z (rotated by -subRad around Y => world (-sin, +cos))
    const fwdX = -Math.sin(subRad);
    const fwdZ = Math.cos(subRad);
    const subNecGeo = trackGeo(new THREE.BoxGeometry(inToM(30), clearH, inToM(36)));
    const subNecMesh = new THREE.Mesh(subNecGeo, mats.xrayNecZone);
    subNecMesh.position.set(
      inToM(targetSub.x) + fwdX * inToM(20),
      clearH * 0.5,
      inToM(targetSub.y) + fwdZ * inToM(20),
    );
    subNecMesh.rotation.y = -subRad;
    const subNecEdge = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(subNecGeo)), mats.xrayNecEdge);
    subNecEdge.position.copy(subNecMesh.position);
    subNecEdge.rotation.copy(subNecMesh.rotation);
    xrayMepGroup.add(subNecMesh, subNecEdge);

    // Overhead EMT feeder conduit path from SE Main Panel -> 100A Subpanel
    if (mep.mainPanel) {
      const conduitY = inToM(joistH - 4);
      const pts = [
        new THREE.Vector3(inToM(mep.mainPanel.x), inToM(70), inToM(mep.mainPanel.y)),
        new THREE.Vector3(inToM(mep.mainPanel.x), conduitY, inToM(mep.mainPanel.y)),
        new THREE.Vector3(inToM(mep.mainPanel.x), conduitY, inToM(458)),
        new THREE.Vector3(inToM(356), conduitY, inToM(458)),
        new THREE.Vector3(inToM(356), conduitY, inToM(targetSub.y)),
        new THREE.Vector3(inToM(targetSub.x), conduitY, inToM(targetSub.y)),
        new THREE.Vector3(inToM(targetSub.x), inToM(68), inToM(targetSub.y)),
      ];
      const up = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segLen = a.distanceTo(b);
        if (segLen < 0.02) continue;
        const tube = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(inToM(0.85), inToM(0.85), segLen, 8)),
          mats.conduitCyan,
        );
        tube.position.copy(a).add(b).multiplyScalar(0.5);
        tube.quaternion.setFromUnitVectors(up, b.clone().sub(a).normalize());
        xrayMepGroup.add(tube);
      }
    }
  }

  // 8. Existing Bathroom Rough-In Caps (shown subtly in X-Ray mode)
  for (const ri of mep.existingRoughIns ?? []) {
    const r = inToM((ri.diameter ?? 4) * 0.5);
    const h = inToM(8);
    const cap = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(r, r, h, 14)), mats.roughInRed);
    cap.position.set(inToM(ri.x), h * 0.5, inToM(ri.y));
    xrayMepGroup.add(cap);
  }

  return { mepGroup, xrayMepGroup };
}

/**
 * Builds detailed architectural millwork, appliances, spa fixtures, and furniture in true meters.
 * Intelligently adapts orientation when fixtures have depth > width (e.g. N-S islands & dining tables).
 */
function buildCraftedFixture(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  mats: SceneMaterialLibrary,
  fix: Fixture,
): THREE.Group {
  const g = new THREE.Group();
  const baseZ = fix.elevationZ ?? 0;
  g.position.set(inToM(fix.x), inToM(baseZ), inToM(fix.y));
  g.rotation.y = -degToRad(fix.rotationDeg ?? 0);

  const w = inToM(Math.max(4, fix.width || 24));
  const d = inToM(Math.max(4, fix.depth || 24));
  const h = inToM(Math.max(4, fix.height || 30));
  const kind = (fix.kind || '').toLowerCase();

  if (kind === 'sofa' || kind === 'sectional' || kind === 'couch') {
    const legH = inToM(4);
    const baseH = h * 0.36;
    const seatH = inToM(6.5);
    const backD = d * 0.24;
    const armW = Math.min(inToM(6.5), w * 0.11);

    // Tapered walnut plinth feet
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = makeBox(trackGeo, inToM(2.2), legH, inToM(2.2), mats.walnutWood, true, true);
        leg.position.set(sx * (w * 0.5 - inToM(4)), legH * 0.5, sz * (d * 0.5 - inToM(4)));
        g.add(leg);
      }
    }

    // Tailored frame base
    const frame = makeBox(trackGeo, w, baseH, d, mats.sofaFabric, true, true);
    frame.position.y = legH + baseH * 0.5;
    const back = makeBox(trackGeo, w, h * 0.84, backD, mats.sofaFabric, true, true);
    back.position.set(0, legH + h * 0.42, -d * 0.5 + backD * 0.5);
    const armL = makeBox(trackGeo, armW, h * 0.62, d, mats.sofaFabric, true, true);
    armL.position.set(-w * 0.5 + armW * 0.5, legH + h * 0.31, 0);
    const armR = makeBox(trackGeo, armW, h * 0.62, d, mats.sofaFabric, true, true);
    armR.position.set(w * 0.5 - armW * 0.5, legH + h * 0.31, 0);
    g.add(frame, back, armL, armR);

    // Individual tufted plush seat & back cushions
    const innerW = w - armW * 2;
    const cushionCount = Math.max(2, Math.min(4, Math.round(innerW / inToM(28))));
    const gap = inToM(0.8);
    const cw = (innerW - gap * (cushionCount + 1)) / cushionCount;
    for (let i = 0; i < cushionCount; i++) {
      const cx = -innerW * 0.5 + gap + cw * 0.5 + i * (cw + gap);
      const seat = makeBox(trackGeo, cw, seatH, d - backD - inToM(1), mats.sofaFabric, true, true);
      seat.position.set(cx, legH + baseH + seatH * 0.35, backD * 0.5);
      const backCush = makeBox(trackGeo, cw * 0.96, h * 0.44, inToM(6.5), mats.sofaFabric, true, true);
      backCush.position.set(cx, legH + baseH + h * 0.25, -d * 0.5 + backD + inToM(3.0));
      backCush.rotation.x = -0.12;
      g.add(seat, backCush);
    }

    // Curated warm amber & cream accent throw pillows
    const pilL = makeBox(trackGeo, inToM(14), inToM(13), inToM(4.5), mats.cushionAccent, false, true);
    pilL.position.set(-innerW * 0.38, legH + baseH + inToM(10), -d * 0.16);
    pilL.rotation.set(-0.14, 0.32, 0.08);
    const pilR = makeBox(trackGeo, inToM(14), inToM(13), inToM(4.5), mats.cushionAccent, false, true);
    pilR.position.set(innerW * 0.38, legH + baseH + inToM(10), -d * 0.16);
    pilR.rotation.set(-0.14, -0.32, -0.08);
    const pilC = makeBox(trackGeo, inToM(12), inToM(11), inToM(4), mats.cushionCream, false, true);
    pilC.position.set(innerW * 0.24, legH + baseH + inToM(9), -d * 0.12);
    pilC.rotation.set(-0.1, -0.22, 0);
    g.add(pilL, pilR, pilC);
  } else if (kind === 'tv' || kind === 'media_console') {
    if (kind === 'tv' && baseZ >= 18) {
      // Sleek Wall-Mounted MantelMount Articulating Bracket (+Z wall side) + Razor-Thin OLED Flat Panel (-Z room side, NO floor credenza!)
      const wallPlate = makeBox(trackGeo, w * 0.34, h * 0.32, inToM(0.8), mats.steelBeam, false, false);
      wallPlate.position.set(0, h * 0.5, d * 0.42);
      const arm = makeBox(trackGeo, w * 0.18, h * 0.14, d * 0.5, mats.steelBeam, false, false);
      arm.position.set(0, h * 0.5, d * 0.12);
      const bezel = makeBox(trackGeo, w, h, inToM(1.3), mats.applianceDark, true, false);
      bezel.position.set(0, h * 0.5, -d * 0.18);
      const panel = makeBox(trackGeo, w - inToM(1.4), h - inToM(1.4), inToM(0.3), mats.screenGlass, false, false);
      panel.position.set(0, h * 0.5, -d * 0.18 - inToM(0.82));
      g.add(wallPlate, arm, bezel, panel);
    } else {
      // Mid-century smoked walnut media credenza + flat-panel TV
      const legH = inToM(5);
      const cabH = inToM(16);
      const cred = makeBox(trackGeo, w, cabH, d, mats.walnutWood, true, true);
      cred.position.y = legH + cabH * 0.5;
      for (const sx of [-0.44, 0.44]) {
        for (const sz of [-0.36, 0.36]) {
          const leg = makeBox(trackGeo, inToM(1.8), legH, inToM(1.8), mats.ironBaluster, false, true);
          leg.position.set(sx * w, legH * 0.5, sz * d);
          g.add(leg);
        }
      }
      const tvW = w * 0.86;
      const tvH = inToM(34);
      const screen = makeBox(trackGeo, tvW, tvH, inToM(1.6), mats.screenGlass, true, false);
      screen.position.set(0, legH + cabH + tvH * 0.5 + inToM(4.5), -d * 0.12);
      const stand = makeBox(trackGeo, tvW * 0.24, inToM(4.5), inToM(6), mats.steelBeam, false, false);
      stand.position.set(0, legH + cabH + inToM(2.25), -d * 0.12);
      g.add(cred, screen, stand);
    }
  } else if (kind === 'dining_table' || kind === 'table') {
    const topT = inToM(1.8);
    const top = makeBox(trackGeo, w, topT, d, mats.warmOak, true, true);
    top.position.y = h - topT * 0.5;
    const apron = makeBox(trackGeo, w - inToM(6), inToM(2.8), d - inToM(6), mats.walnutWood, false, true);
    apron.position.y = h - topT - inToM(1.4);
    g.add(top, apron);

    const legH = h - topT;
    const legT = inToM(2.6);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = makeBox(trackGeo, legT, legH, legT, mats.walnutWood, true, true);
        leg.position.set(sx * (w * 0.5 - inToM(4.5)), legH * 0.5, sz * (d * 0.5 - inToM(4.5)));
        g.add(leg);
      }
    }

    // Minimal sculptural centerpiece bowl
    const bowl = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(5.5), inToM(3.5), inToM(3.2), 18)),
      mats.porcelain,
    );
    bowl.position.set(0, h + inToM(1.6), 0);
    g.add(bowl);

    // Tucked dining chairs cleanly oriented along the LONGER side of the table!
    const longAlongZ = d > w * 1.15;
    const longLen = longAlongZ ? d : w;
    const shortLen = longAlongZ ? w : d;
    const chairsPerSide = Math.max(2, Math.min(4, Math.floor(longLen / inToM(24))));

    for (let i = 0; i < chairsPerSide; i++) {
      const posAlong =
        -longLen * 0.34 + (chairsPerSide > 1 ? (i / (chairsPerSide - 1)) * longLen * 0.68 : 0);
      for (const side of [-1, 1]) {
        const chair = new THREE.Group();
        const seat = makeBox(trackGeo, inToM(16.5), inToM(2.4), inToM(16), mats.sofaFabric, true, true);
        seat.position.y = inToM(18);
        const back = makeBox(trackGeo, inToM(16.5), inToM(14), inToM(2.2), mats.warmOak, true, true);
        back.position.set(0, inToM(26.5), inToM(7.2));
        for (const lx of [-0.38, 0.38]) {
          for (const lz of [-0.38, 0.38]) {
            const cLeg = makeBox(trackGeo, inToM(1.3), inToM(17.5), inToM(1.3), mats.walnutWood, false, true);
            cLeg.position.set(lx * inToM(15), inToM(8.75), lz * inToM(15));
            chair.add(cLeg);
          }
        }
        chair.add(seat, back);

        if (longAlongZ) {
          chair.position.set(side * (shortLen * 0.5 + inToM(6)), 0, posAlong);
          chair.rotation.y = side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        } else {
          chair.position.set(posAlong, 0, side * (shortLen * 0.5 + inToM(6)));
          chair.rotation.y = side > 0 ? 0 : Math.PI;
        }
        g.add(chair);
      }
    }
  } else if (kind === 'island') {
    // Luxury Waterfall Quartz Kitchen Island with Smoked-Slate Shaker Base & Oak Barstools
    const longAlongZ = d > w * 1.15;
    const topT = inToM(1.9);
    const toeH = inToM(3.8);
    const cabH = h - topT - toeH;

    // Quartz top slab
    const top = makeBox(trackGeo, w, topT, d, mats.counterQuartz, true, true);
    top.position.y = h - topT * 0.5;
    g.add(top);

    if (longAlongZ) {
      // N-S Island (e.g. c2 36"x72"): overhang on -X side for barstools, shaker cabinet on +X
      const cabW = w * 0.68;
      const cab = makeBox(trackGeo, cabW, cabH, d - inToM(3.8), mats.cabinetIsland, true, true);
      cab.position.set(w * 0.14, toeH + cabH * 0.5, 0);
      const toe = makeBox(trackGeo, cabW - inToM(2.5), toeH, d - inToM(6), mats.applianceDark, false, true);
      toe.position.set(w * 0.14, toeH * 0.5, 0);
      // Waterfall quartz mitered end panels at North & South ends
      for (const sz of [-1, 1]) {
        const wf = makeBox(trackGeo, w, h - topT, inToM(1.9), mats.counterQuartz, true, true);
        wf.position.set(0, (h - topT) * 0.5, sz * (d * 0.5 - inToM(0.95)));
        g.add(wf);
      }
      g.add(cab, toe);

      const stoolCount = Math.max(2, Math.min(4, Math.floor(d / inToM(24))));
      for (let i = 0; i < stoolCount; i++) {
        const sz = -d * 0.34 + (stoolCount > 1 ? (i / (stoolCount - 1)) * d * 0.68 : 0);
        const stool = new THREE.Group();
        stool.position.set(-w * 0.5 - inToM(5), 0, sz);
        const seat = makeBox(trackGeo, inToM(13.5), inToM(2.2), inToM(14.5), mats.warmOak, true, true);
        seat.position.y = inToM(25.5);
        const lowBack = makeBox(trackGeo, inToM(2.0), inToM(6.5), inToM(14.5), mats.warmOak, true, true);
        lowBack.position.set(-inToM(6.2), inToM(29.5), 0);
        const ped = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(inToM(1.0), inToM(1.4), inToM(24.5), 10)),
          mats.ironBaluster,
        );
        ped.position.y = inToM(12.25);
        const baseDisc = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(inToM(6.5), inToM(6.8), inToM(0.8), 16)),
          mats.ironBaluster,
        );
        baseDisc.position.y = inToM(0.4);
        stool.add(seat, lowBack, ped, baseDisc);
        g.add(stool);
      }
    } else {
      // E-W Island: overhang on +Z side for barstools
      const cabD = d * 0.68;
      const cab = makeBox(trackGeo, w - inToM(3.8), cabH, cabD, mats.cabinetIsland, true, true);
      cab.position.set(0, toeH + cabH * 0.5, -d * 0.14);
      const toe = makeBox(trackGeo, w - inToM(6), toeH, cabD - inToM(2.5), mats.applianceDark, false, true);
      toe.position.set(0, toeH * 0.5, -d * 0.14);
      for (const sx of [-1, 1]) {
        const wf = makeBox(trackGeo, inToM(1.9), h - topT, d, mats.counterQuartz, true, true);
        wf.position.set(sx * (w * 0.5 - inToM(0.95)), (h - topT) * 0.5, 0);
        g.add(wf);
      }
      g.add(cab, toe);

      const stoolCount = Math.max(2, Math.min(4, Math.floor(w / inToM(24))));
      for (let i = 0; i < stoolCount; i++) {
        const sx = -w * 0.34 + (stoolCount > 1 ? (i / (stoolCount - 1)) * w * 0.68 : 0);
        const stool = new THREE.Group();
        stool.position.set(sx, 0, d * 0.5 + inToM(5));
        const seat = makeBox(trackGeo, inToM(14.5), inToM(2.2), inToM(13.5), mats.warmOak, true, true);
        seat.position.y = inToM(25.5);
        const lowBack = makeBox(trackGeo, inToM(14.5), inToM(6.5), inToM(2.0), mats.warmOak, true, true);
        lowBack.position.set(0, inToM(29.5), inToM(6.2));
        const ped = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(inToM(1.0), inToM(1.4), inToM(24.5), 10)),
          mats.ironBaluster,
        );
        ped.position.y = inToM(12.25);
        const baseDisc = new THREE.Mesh(
          trackGeo(new THREE.CylinderGeometry(inToM(6.5), inToM(6.8), inToM(0.8), 16)),
          mats.ironBaluster,
        );
        baseDisc.position.y = inToM(0.4);
        stool.add(seat, lowBack, ped, baseDisc);
        g.add(stool);
      }
    }
  } else if (kind === 'fridge' || kind === 'refrigerator') {
    const body = makeBox(trackGeo, w, h, d, mats.applianceSteel, true, true);
    body.position.y = h * 0.5;
    // French doors vertical + horizontal freezer split seams
    const vSeam = makeBox(trackGeo, inToM(0.45), h * 0.66, inToM(0.45), mats.applianceDark, false, false);
    vSeam.position.set(0, h * 0.66, d * 0.5 + inToM(0.18));
    const hSeam = makeBox(trackGeo, w * 0.98, inToM(0.5), inToM(0.45), mats.applianceDark, false, false);
    hSeam.position.set(0, h * 0.33, d * 0.5 + inToM(0.18));
    // Ice/water dispenser recess
    const disp = makeBox(trackGeo, w * 0.24, inToM(11), inToM(0.8), mats.applianceDark, false, false);
    disp.position.set(-w * 0.24, h * 0.62, d * 0.5 + inToM(0.1));
    for (const side of [-1, 1]) {
      const handle = makeBox(trackGeo, inToM(0.9), inToM(24), inToM(1.9), mats.chromeHardware, false, false);
      handle.position.set(side * inToM(2.4), h * 0.66, d * 0.5 + inToM(1.1));
      g.add(handle);
    }
    const fzHandle = makeBox(trackGeo, w * 0.68, inToM(1.0), inToM(1.9), mats.chromeHardware, false, false);
    fzHandle.position.set(0, h * 0.28, d * 0.5 + inToM(1.1));
    g.add(body, vSeam, hSeam, disp, fzHandle);
  } else if (kind === 'range' || kind === 'stove') {
    const body = makeBox(trackGeo, w, h, d, mats.applianceSteel, true, true);
    body.position.y = h * 0.5;
    const cooktop = makeBox(trackGeo, w * 0.95, inToM(0.8), d * 0.9, mats.screenGlass, false, false);
    cooktop.position.set(0, h + inToM(0.25), 0);
    // 4 subtle induction burner rings
    for (const bx of [-0.24, 0.24]) {
      for (const bz of [-0.2, 0.2]) {
        const ring = new THREE.Mesh(
          trackGeo(new THREE.RingGeometry(inToM(2.8), inToM(3.2), 20)),
          mats.chromeHardware,
        );
        ring.rotation.x = -Math.PI * 0.5;
        ring.position.set(bx * w, h + inToM(0.7), bz * d);
        g.add(ring);
      }
    }
    const ovenWin = makeBox(trackGeo, w * 0.76, h * 0.44, inToM(0.7), mats.screenGlass, false, false);
    ovenWin.position.set(0, h * 0.45, d * 0.5 + inToM(0.2));
    const ovenHandle = makeBox(trackGeo, w * 0.82, inToM(1.1), inToM(2.0), mats.chromeHardware, false, false);
    ovenHandle.position.set(0, h * 0.72, d * 0.5 + inToM(1.2));
    // Overhead stainless chimney range hood + warm downlight strip
    const hood = makeBox(trackGeo, w, inToM(8.5), d * 0.78, mats.applianceSteel, true, true);
    hood.position.set(0, h + inToM(30), -d * 0.11);
    const hoodLight = makeBox(trackGeo, w * 0.6, inToM(0.6), inToM(3), mats.underCabinetGlow, false, false);
    hoodLight.position.set(0, h + inToM(25.6), -d * 0.15);
    const chimney = makeBox(trackGeo, w * 0.36, inToM(34), d * 0.38, mats.applianceSteel, true, true);
    chimney.position.set(0, h + inToM(51), -d * 0.26);
    g.add(body, cooktop, ovenWin, ovenHandle, hood, hoodLight, chimney);
  } else if (kind === 'sink' || kind === 'kitchen_sink') {
    const toeH = inToM(3.8);
    const topT = inToM(1.7);
    const cabH = h - topT - toeH;
    const toe = makeBox(trackGeo, w - inToM(0.5), toeH, d - inToM(2.5), mats.applianceDark, false, true);
    toe.position.set(0, toeH * 0.5, -inToM(1.2));
    const cab = makeBox(trackGeo, w, cabH, d, mats.cabinetLight, true, true);
    cab.position.y = toeH + cabH * 0.5;
    // Shaker door recessed faces + brushed brass pulls
    for (const side of [-1, 1]) {
      const panel = makeBox(trackGeo, w * 0.42, cabH * 0.74, inToM(0.5), mats.cabinetRecess, false, true);
      panel.position.set(side * w * 0.24, toeH + cabH * 0.5, d * 0.5 + inToM(0.15));
      const pull = makeBox(trackGeo, inToM(0.55), inToM(5.5), inToM(1.2), mats.brassHardware, false, false);
      pull.position.set(side * inToM(2.2), toeH + cabH * 0.72, d * 0.5 + inToM(0.75));
      g.add(panel, pull);
    }
    const top = makeBox(trackGeo, w + inToM(0.8), topT, d + inToM(0.8), mats.counterQuartz, true, true);
    top.position.y = h - topT * 0.5;
    const backsplash = makeBox(trackGeo, w + inToM(0.8), inToM(16), inToM(0.9), mats.counterQuartz, false, true);
    backsplash.position.set(0, h + inToM(8), -d * 0.5 + inToM(0.3));
    const underGlow = makeBox(trackGeo, w * 0.86, inToM(0.6), inToM(1.6), mats.underCabinetGlow, false, false);
    underGlow.position.set(0, h + inToM(16.2), -d * 0.42);
    const basin = makeBox(trackGeo, w * 0.72, inToM(1.0), d * 0.64, mats.applianceSteel, false, false);
    basin.position.set(0, h + inToM(0.15), inToM(0.8));
    // Sculpted gooseneck kitchen faucet
    const stem = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(0.6), inToM(0.75), inToM(10.5), 10)),
      mats.brassHardware,
    );
    stem.position.set(0, h + inToM(5.25), -d * 0.34);
    const arch = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(inToM(3.2), inToM(0.55), 8, 16, Math.PI)),
      mats.brassHardware,
    );
    arch.rotation.y = Math.PI * 0.5;
    arch.position.set(0, h + inToM(10.4), -d * 0.34 + inToM(3.2));
    g.add(toe, cab, top, backsplash, underGlow, basin, stem, arch);
  } else if (kind === 'dishwasher') {
    const topT = inToM(1.7);
    const cab = makeBox(trackGeo, w, h - topT, d, mats.applianceSteel, true, true);
    cab.position.y = (h - topT) * 0.5;
    const top = makeBox(trackGeo, w + inToM(0.6), topT, d + inToM(0.6), mats.counterQuartz, true, true);
    top.position.y = h - topT * 0.5;
    const handle = makeBox(trackGeo, w * 0.74, inToM(1.0), inToM(1.8), mats.chromeHardware, false, false);
    handle.position.set(0, h - inToM(5.5), d * 0.5 + inToM(0.95));
    const backsplash = makeBox(trackGeo, w + inToM(0.6), inToM(16), inToM(0.9), mats.counterQuartz, false, true);
    backsplash.position.set(0, h + inToM(8), -d * 0.5 + inToM(0.3));
    const underGlow = makeBox(trackGeo, w * 0.84, inToM(0.6), inToM(1.6), mats.underCabinetGlow, false, false);
    underGlow.position.set(0, h + inToM(16.2), -d * 0.42);
    g.add(cab, top, handle, backsplash, underGlow);
  } else if (kind === 'bed_queen' || kind === 'bed_king' || kind === 'bed') {
    const legH = inToM(4.5);
    const frameH = inToM(9.5);
    const mattH = inToM(11.5);
    const headD = inToM(4.2);
    const frameD = Math.max(inToM(20), d - headD - inToM(0.2));
    const frameCenterZ = (headD + inToM(0.2)) * 0.5;
    const frame = makeBox(trackGeo, w, frameH, frameD, mats.warmOak, true, true);
    frame.position.set(0, legH + frameH * 0.5, frameCenterZ);
    for (const sx of [-0.44, 0.44]) {
      for (const sz of [-0.34, 0.44]) {
        const leg = makeBox(trackGeo, inToM(2.4), legH, inToM(2.4), mats.walnutWood, false, true);
        leg.position.set(sx * w, legH * 0.5, sz * d);
        g.add(leg);
      }
    }
    const mattress = makeBox(trackGeo, w * 0.96, mattH, frameD * 0.96, mats.bedLinen, true, true);
    mattress.position.set(0, legH + frameH + mattH * 0.5, frameCenterZ);

    // Channel-tufted upholstered architectural headboard (cleanly behind oak frame with zero coplanar overlap)
    const headH = inToM(48);
    const headFrame = makeBox(trackGeo, w + inToM(4), headH, headD, mats.bedHeadboard, true, true);
    headFrame.position.set(0, headH * 0.5, -d * 0.5 + headD * 0.5);
    g.add(frame, mattress, headFrame);

    // Folded slate-blue woven throw across foot of bed
    const throwB = makeBox(trackGeo, w * 0.985, mattH * 0.28, d * 0.32, mats.bedThrow, true, true);
    throwB.position.set(0, legH + frameH + mattH + inToM(0.6), d * 0.3);
    g.add(throwB);

    // Layered sleeping + accent pillows
    for (const side of [-1, 1]) {
      const backPil = makeBox(trackGeo, w * 0.38, inToM(8), inToM(14), mats.bedLinen, true, true);
      backPil.position.set(side * w * 0.23, legH + frameH + mattH + inToM(4.2), -d * 0.34);
      backPil.rotation.x = -0.25;
      const frontPil = makeBox(trackGeo, w * 0.28, inToM(6.5), inToM(10), mats.cushionAccent, true, true);
      frontPil.position.set(side * w * 0.19, legH + frameH + mattH + inToM(3.5), -d * 0.22);
      frontPil.rotation.x = -0.18;
      g.add(backPil, frontPil);
    }
  } else if (kind === 'desk') {
    const topT = inToM(1.7);
    const top = makeBox(trackGeo, w, topT, d, mats.warmOak, true, true);
    top.position.y = h - topT * 0.5;
    g.add(top);

    // Matte-black steel architectural trestle legs
    for (const side of [-1, 1]) {
      const col = makeBox(trackGeo, inToM(2.2), h - topT, inToM(3.2), mats.ironBaluster, true, true);
      col.position.set(side * (w * 0.5 - inToM(5)), (h - topT) * 0.5, 0);
      const foot = makeBox(trackGeo, inToM(2.5), inToM(1.6), d * 0.84, mats.ironBaluster, false, true);
      foot.position.set(side * (w * 0.5 - inToM(5)), inToM(0.8), 0);
      g.add(col, foot);
    }

    // Desk mat + slim mechanical keyboard
    const mat = makeBox(trackGeo, inToM(32), inToM(0.25), inToM(13), mats.applianceDark, false, true);
    mat.position.set(0, h + inToM(0.12), d * 0.14);
    const kb = makeBox(trackGeo, inToM(14), inToM(0.8), inToM(5.2), mats.applianceSteel, false, true);
    kb.position.set(0, h + inToM(0.6), d * 0.14);
    g.add(mat, kb);

    // Dual sleek WFH monitors on elevated stand arms
    for (const side of [-1, 1]) {
      const stand = makeBox(trackGeo, inToM(1.6), inToM(10), inToM(1.6), mats.ironBaluster, false, false);
      stand.position.set(side * inToM(12.5), h + inToM(5), -d * 0.28);
      const mon = makeBox(trackGeo, inToM(23), inToM(13.5), inToM(1.1), mats.screenGlass, true, false);
      mon.position.set(side * inToM(12.5), h + inToM(12.5), -d * 0.24);
      mon.rotation.y = -side * 0.16;
      g.add(stand, mon);
    }

    // Ergonomic task chair tucked at front (+Z)
    const seat = makeBox(trackGeo, inToM(19), inToM(2.8), inToM(18.5), mats.applianceDark, true, true);
    seat.position.set(0, inToM(18.5), d * 0.5 + inToM(9));
    const back = makeBox(trackGeo, inToM(18), inToM(23), inToM(2.0), mats.applianceDark, true, true);
    back.position.set(0, inToM(31), d * 0.5 + inToM(17.5));
    back.rotation.x = 0.08;
    const ped = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(1.3), inToM(1.5), inToM(17), 10)),
      mats.chromeHardware,
    );
    ped.position.set(0, inToM(8.5), d * 0.5 + inToM(9));
    const starBase = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(11), inToM(11), inToM(1.2), 5)),
      mats.ironBaluster,
    );
    starBase.position.set(0, inToM(1.2), d * 0.5 + inToM(9));
    g.add(seat, back, ped, starBase);
  } else if (kind === 'toilet') {
    const tank = makeBox(trackGeo, w * 0.86, inToM(27), d * 0.34, mats.porcelain, true, true);
    tank.position.set(0, inToM(15), -d * 0.32);
    const flushBtn = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(1.2), inToM(1.2), inToM(0.5), 12)),
      mats.chromeHardware,
    );
    flushBtn.position.set(0, inToM(28.7), -d * 0.32);
    const bowl = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(w * 0.42, w * 0.3, inToM(15.5), 20)),
      mats.porcelain,
    );
    bowl.position.set(0, inToM(7.75), d * 0.14);
    bowl.castShadow = true;
    bowl.receiveShadow = true;
    const lid = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(w * 0.43, w * 0.43, inToM(1.4), 20)),
      mats.porcelain,
    );
    lid.position.set(0, inToM(16.2), d * 0.14);
    g.add(tank, flushBtn, bowl, lid);
  } else if (kind === 'vanity' || kind === 'double_vanity') {
    const toeH = inToM(4.5);
    const topT = inToM(1.8);
    const cabH = h - topT - toeH;
    const cab = makeBox(trackGeo, w, cabH, d, mats.warmOak, true, true);
    cab.position.y = toeH + cabH * 0.5;
    const top = makeBox(trackGeo, w + inToM(0.8), topT, d + inToM(0.8), mats.counterQuartz, true, true);
    top.position.y = h - topT * 0.5;

    const basins = kind === 'double_vanity' || w > inToM(46) ? [-0.26, 0.26] : [0];
    for (const bx of basins) {
      const bowl = makeBox(trackGeo, inToM(17), inToM(1.0), inToM(12.5), mats.porcelain, false, false);
      bowl.position.set(bx * w, h + inToM(0.2), inToM(0.5));
      const faucet = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(inToM(0.6), inToM(0.8), inToM(6.5), 10)),
        mats.brassHardware,
      );
      faucet.position.set(bx * w, h + inToM(3.25), -d * 0.32);
      const spout = makeBox(trackGeo, inToM(0.9), inToM(0.9), inToM(4.5), mats.brassHardware, false, false);
      spout.position.set(bx * w, h + inToM(6.0), -d * 0.22);
      g.add(bowl, faucet, spout);
    }

    // Floating frameless architectural mirror + glowing warm LED halo backlight!
    const mirrorW = w * 0.9;
    const mirrorH = inToM(34);
    const mirrorY = h + inToM(25);
    const halo = makeBox(trackGeo, mirrorW + inToM(2.6), mirrorH + inToM(2.6), inToM(0.6), mats.ledBacklight, false, false);
    halo.position.set(0, mirrorY, -d * 0.5 + inToM(0.35));
    const mirror = makeBox(trackGeo, mirrorW, mirrorH, inToM(0.9), mats.vanityMirror, false, false);
    mirror.position.set(0, mirrorY, -d * 0.5 + inToM(1.1));
    g.add(cab, top, halo, mirror);
  } else if (kind === 'bathtub' || kind === 'tub') {
    // Sculpted Freestanding Oval Soaking Tub + Floor-Mounted Brushed Chrome Filler!
    const longAlongZ = d > w;
    const maj = Math.max(w, d);
    const min = Math.min(w, d);
    const tubGroup = new THREE.Group();
    if (longAlongZ) tubGroup.rotation.y = Math.PI * 0.5;

    const outer = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(min * 0.49, min * 0.42, h, 28)),
      mats.porcelain,
    );
    outer.scale.set(maj / min, 1, 1);
    outer.position.y = h * 0.5;
    outer.castShadow = true;
    outer.receiveShadow = true;

    const innerWater = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(min * 0.42, min * 0.42, inToM(1.2), 24)),
      mats.windowGlass,
    );
    innerWater.scale.set((maj - inToM(4.5)) / min, 1, 1);
    innerWater.position.y = h - inToM(1.2);

    // Floor-mounted chrome tub filler
    const riser = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(0.75), inToM(0.95), h + inToM(12), 10)),
      mats.chromeHardware,
    );
    riser.position.set(0, (h + inToM(12)) * 0.5, -min * 0.5 - inToM(2.5));
    const spout = makeBox(trackGeo, inToM(1.0), inToM(1.0), inToM(8), mats.chromeHardware, false, false);
    spout.position.set(0, h + inToM(11.5), -min * 0.5 + inToM(1.2));

    tubGroup.add(outer, innerWater, riser, spout);
    g.add(tubGroup);
  } else if (kind === 'shower') {
    // Frameless Low-Iron Glass Wet-Room Shower + Chrome Rainfall Head & Linear Drain
    const curbH = inToM(3.8);
    const curb = makeBox(trackGeo, w, curbH, d, mats.porcelain, false, true);
    curb.position.y = curbH * 0.5;
    const drain = makeBox(trackGeo, w * 0.65, inToM(0.3), inToM(2.2), mats.chromeHardware, false, false);
    drain.position.set(0, curbH + inToM(0.15), -d * 0.28);

    const glassH = inToM(80);
    const frontGlass = makeBox(trackGeo, w, glassH, inToM(0.45), mats.showerGlass, false, false);
    frontGlass.position.set(0, curbH + glassH * 0.5, d * 0.5);
    const sideGlass = makeBox(trackGeo, inToM(0.45), glassH, d, mats.showerGlass, false, false);
    sideGlass.position.set(w * 0.5, curbH + glassH * 0.5, 0);
    // Crisp matte-black / chrome frameless top bar + door pull
    const topBar = makeBox(trackGeo, w, inToM(1.0), inToM(1.0), mats.chromeHardware, false, false);
    topBar.position.set(0, curbH + glassH, d * 0.5);
    const doorPull = makeBox(trackGeo, inToM(0.8), inToM(10), inToM(2.4), mats.chromeHardware, false, false);
    doorPull.position.set(-w * 0.2, inToM(42), d * 0.5);

    // Chrome Rainfall Shower Head + Wall Arm + Mixing Valve
    const rainDrop = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(0.6), inToM(0.6), inToM(12), 10)),
      mats.chromeHardware,
    );
    rainDrop.position.set(0, inToM(92), -d * 0.12);
    const rainHead = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(5.2), inToM(5.5), inToM(0.9), 20)),
      mats.chromeHardware,
    );
    rainHead.position.set(0, inToM(86), -d * 0.12);
    const valve = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(inToM(2.5), inToM(2.5), inToM(1.4), 16)),
      mats.chromeHardware,
    );
    valve.rotation.x = Math.PI * 0.5;
    valve.position.set(0, inToM(44), -d * 0.48);

    g.add(curb, drain, frontGlass, sideGlass, topBar, doorPull, rainDrop, rainHead, valve);
  } else if (kind === 'washer' || kind === 'dryer') {
    const body = makeBox(trackGeo, w, h, d, mats.applianceWhite, true, true);
    body.position.y = h * 0.5;
    const ctrlBand = makeBox(trackGeo, w * 0.96, inToM(5.5), inToM(0.8), mats.applianceDark, false, false);
    ctrlBand.position.set(0, h - inToM(4.2), d * 0.5 + inToM(0.15));
    const doorRing = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(Math.min(w, h) * 0.34, Math.min(w, h) * 0.34, inToM(1.4), 22)),
      mats.chromeHardware,
    );
    doorRing.rotation.x = Math.PI * 0.5;
    doorRing.position.set(0, h * 0.45, d * 0.5 + inToM(0.35));
    const doorGlass = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(Math.min(w, h) * 0.28, Math.min(w, h) * 0.28, inToM(1.6), 22)),
      mats.screenGlass,
    );
    doorGlass.rotation.x = Math.PI * 0.5;
    doorGlass.position.set(0, h * 0.45, d * 0.5 + inToM(0.45));
    g.add(body, ctrlBand, doorRing, doorGlass);
  } else if (kind === 'bookcase') {
    // Architectural Warm Oak Bookcase / Credenza with Curated Books
    const longAlongZ = d > w * 1.15;
    const outer = makeBox(trackGeo, w, h, d, mats.warmOak, true, true);
    outer.position.y = h * 0.5;
    g.add(outer);
    const tiers = Math.max(2, Math.min(5, Math.floor(h / inToM(14))));
    const bookMats = [mats.bookAccentA, mats.bookAccentB, mats.bookAccentC];
    for (let t = 0; t < tiers; t++) {
      const sy = inToM(8) + (t / Math.max(1, tiers)) * (h - inToM(12));
      const bookRow = makeBox(
        trackGeo,
        longAlongZ ? w * 0.72 : w * 0.58,
        inToM(7.5),
        longAlongZ ? d * 0.58 : d * 0.72,
        bookMats[t % bookMats.length],
        false,
        true,
      );
      bookRow.position.set(0, sy, 0);
      g.add(bookRow);
    }
  } else if (kind === 'pantry_shelf' || kind === 'shelving' || kind === 'closet_rod') {
    const longAlongZ = d > w * 1.15;
    const tierCount = h > inToM(50) ? 5 : 2;
    for (let t = 0; t < tierCount; t++) {
      const shelf = makeBox(trackGeo, w, inToM(1.4), d, mats.pantryShelf, true, true);
      shelf.position.y = inToM(10) + (t / Math.max(1, tierCount - 1)) * (h - inToM(14));
      g.add(shelf);
    }
    const postOffset = longAlongZ ? d * 0.5 - inToM(1) : w * 0.5 - inToM(1);
    for (const s of [-1, 1]) {
      const post = makeBox(
        trackGeo,
        longAlongZ ? w : inToM(1.5),
        h,
        longAlongZ ? inToM(1.5) : d,
        mats.pantryShelf,
        true,
        true,
      );
      post.position.set(longAlongZ ? 0 : s * postOffset, h * 0.5, longAlongZ ? s * postOffset : 0);
      g.add(post);
    }
  } else if (kind === 'subpanel') {
    const panelH = Math.max(h, inToM(30));
    const box = makeBox(trackGeo, w, panelH, Math.max(d, inToM(4.5)), mats.subpanelBox, true, true);
    box.position.y = baseZ > 1 ? panelH * 0.5 : inToM(54);
    g.add(box);
  } else if (kind === 'counter' || kind === 'cabinet') {
    const topT = inToM(1.7);
    const cab = makeBox(trackGeo, w, h - topT, d, mats.cabinetLight, true, true);
    cab.position.y = (h - topT) * 0.5;
    const top = makeBox(trackGeo, w + inToM(0.6), topT, d + inToM(0.6), mats.counterQuartz, true, true);
    top.position.y = h - topT * 0.5;
    g.add(cab, top);
  } else {
    const generic = makeBox(trackGeo, w, h, d, mats.cabinetLight, true, true);
    generic.position.y = h * 0.5;
    g.add(generic);
  }

  return g;
}

/**
 * Generates crisp hi-DPI CanvasTexture floating room labels for Blueprint mode
 * showing Room Name + Area (sq ft) + Flooring tag floating cleanly above the floor.
 */
function buildBlueprintRoomLabel(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  trackMat: <T extends THREE.Material>(m: T) => T,
  trackTex: <T extends THREE.Texture>(t: T) => T,
  room: RoomZone,
): THREE.Mesh | null {
  if (typeof document === 'undefined' || !room.labelPos || room.areaSqFt < 14) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 148;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Obsidian translucent pill with crisp 1px architectural hairline
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const r = 18;
  ctx.beginPath();
  ctx.roundRect(6, 6, canvas.width - 12, canvas.height - 12, r);
  ctx.fillStyle = 'rgba(10, 10, 9, 0.84)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(76, 201, 240, 0.65)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Room Name
  ctx.fillStyle = '#F5F3EE';
  ctx.font = '600 32px "Space Grotesk", "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const title = room.name.length > 26 ? room.name.slice(0, 25) + '…' : room.name;
  ctx.fillText(title, canvas.width * 0.5, 52);

  // Dimension + Flooring metadata row in Amber & Cyan
  const areaStr = `${Math.round(room.areaSqFt)} SQ FT`;
  const floorStr = (room.flooring || 'concrete').toUpperCase();
  ctx.font = '600 24px ui-monospace, "JetBrains Mono", Menlo, monospace';
  ctx.fillStyle = '#E5A93C';
  ctx.fillText(`${areaStr}  ·  ${floorStr}`, canvas.width * 0.5, 102);

  const tex = trackTex(new THREE.CanvasTexture(canvas));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;

  const mat = trackMat(
    new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    }),
  );

  // Scale label cleanly to room footprint so small closets get tidy plaques & large rooms stay legible
  const wM = THREE.MathUtils.clamp(Math.sqrt(room.areaSqFt) * 0.14, 0.72, 1.55);
  const hM = wM * (canvas.height / canvas.width);
  const mesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(wM, hM)), mat);
  mesh.rotation.x = -Math.PI * 0.5;
  mesh.position.set(inToM(room.labelPos[0]), 0.042, inToM(room.labelPos[1]));
  return mesh;
}

/**
 * Builds glowing amber perimeter floor alignment corner ticks & dashes so when
 * `hideExteriorWalls` is active in Quest AR Passthrough, the user can immediately verify
 * physical corner/baseboard registration without obstructing real walls/windows.
 */
function buildPerimeterAlignmentTicks(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  mats: SceneMaterialLibrary,
  footprint: [number, number][],
): THREE.Group {
  const g = new THREE.Group();
  const tickW = 0.032; // 3.2cm crisp amber floor alignment laser line

  for (let i = 0; i < footprint.length; i++) {
    const a = footprint[i];
    const b = footprint[(i + 1) % footprint.length];
    const ax = inToM(a[0]);
    const az = inToM(a[1]);
    const bx = inToM(b[0]);
    const bz = inToM(b[1]);
    const dx = bx - ax;
    const dz = bz - az;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 0.05) continue;
    const angle = Math.atan2(dz, dx);

    // Corner L-arm markers (0.35m from each corner)
    const armLen = Math.min(0.38, segLen * 0.35);
    for (const frac of [armLen * 0.5 / segLen, 1 - (armLen * 0.5) / segLen]) {
      const bar = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(armLen, tickW)),
        mats.blueprintPerimeterTape,
      );
      bar.rotation.x = -Math.PI * 0.5;
      bar.rotation.z = -angle;
      bar.position.set(ax + dx * frac, 0.01, az + dz * frac);
      g.add(bar);
    }

    // Subtle midpoint alignment tick on long perimeter walls
    if (segLen > 2.2) {
      const midTick = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(0.45, tickW * 0.85)),
        mats.blueprintPerimeterTape,
      );
      midTick.rotation.x = -Math.PI * 0.5;
      midTick.rotation.z = -angle;
      midTick.position.set(ax + dx * 0.5, 0.01, az + dz * 0.5);
      g.add(midTick);
    }
  }
  return g;
}

/**
 * Builds the complete high-craft 1:1 meter-scale 3D Architectural Plan Group with
 * live switching across all 4 visualization modes (Full 3D, 42" Cutaway, Blueprint, X-Ray),
 * Quest AR Exterior Wall hiding, smooth AR opacity control, and leak-free disposal.
 */
export function buildArchitecturalPlanGroup(
  shell: BasementShell,
  plan: FloorPlan,
  optionsInput?: Partial<SceneBuildOptions>,
): BuiltPlanHandles {
  const opts: SceneBuildOptions = { ...DEFAULT_OPTIONS, ...optionsInput };
  const tracker = createTracker();
  const mats = createSceneMaterials(8);

  const root = new THREE.Group();
  root.name = `ArchitecturalPlan_${plan.id}`;

  const boundsW = shell.bounds?.width ?? 667.82;
  const boundsH = shell.bounds?.height ?? 661.82;
  const joistH = shell.bounds?.slabToJoistHeight ?? 108;
  const genieDrop = shell.bounds?.genieClipDrop ?? 2.5;
  const finishedCeilH = joistH - genieDrop; // 105.5"

  const footprint = buildFootprintPolygon(shell.perimeterWalls ?? [], boundsW, boundsH);
  const slabShape = makeMeterFloorShape(footprint);

  // Organized semantic groups
  const exteriorGroup = new THREE.Group();
  exteriorGroup.name = 'ExteriorShell';
  const perimeterTicksGroup = buildPerimeterAlignmentTicks(tracker.trackGeo, mats, footprint);
  perimeterTicksGroup.name = 'PerimeterAlignmentTicks';
  const floorsGroup = new THREE.Group();
  floorsGroup.name = 'RoomFloors';
  const stairGroup = buildCentralStaircase(tracker.trackGeo, mats, shell);
  stairGroup.name = 'CentralStairs';
  const interiorWallsGroup = new THREE.Group();
  interiorWallsGroup.name = 'InteriorWalls';
  const furnitureGroup = new THREE.Group();
  furnitureGroup.name = 'FurnitureAndMillwork';
  const normalPolesGroup = new THREE.Group();
  normalPolesGroup.name = 'StructuralPolesNormal';
  const ceilingGroup = new THREE.Group();
  ceilingGroup.name = 'AcousticCeiling';
  const blueprintGroup = new THREE.Group();
  blueprintGroup.name = 'BlueprintOverlay';
  const xrayGroup = new THREE.Group();
  xrayGroup.name = 'XRayStructuralOverlay';

  const interiorCutawayParts: CutawayWallParts[] = [];
  const exteriorCutawayParts: CutawayWallParts[] = [];
  const encasedPoleUpperParts: THREE.Object3D[] = [];
  const encasedPoleCutCaps: THREE.Object3D[] = [];

  // 1. Continuous 6" Epoxy Concrete Slab (inside exteriorGroup so Quest AR shows real concrete floor!)
  const slabGeo = tracker.trackGeo(
    new THREE.ExtrudeGeometry(slabShape, {
      depth: inToM(6),
      bevelEnabled: false,
    }),
  );
  const slabMesh = new THREE.Mesh(slabGeo, mats.floor.concrete);
  slabMesh.rotation.x = -Math.PI * 0.5;
  slabMesh.position.y = -inToM(6);
  slabMesh.receiveShadow = true;
  exteriorGroup.add(slabMesh);

  // 2. Per-Room Meter-UV Flooring Polygons (Carpet, Wide-Plank Oak Laminate, Porcelain Tile)
  for (const room of plan.rooms ?? []) {
    if (!room.polygon || room.polygon.length < 3) continue;
    const matKey: FlooringMaterial =
      room.flooring === 'carpet' || room.flooring === 'laminate' || room.flooring === 'tile'
        ? room.flooring
        : 'concrete';
    if (matKey !== 'concrete') {
      const shape = makeMeterFloorShape(room.polygon);
      const roomGeo = tracker.trackGeo(new THREE.ShapeGeometry(shape));
      const roomMesh = new THREE.Mesh(roomGeo, mats.floor[matKey]);
      roomMesh.rotation.x = -Math.PI * 0.5;
      roomMesh.position.y = 0.004;
      roomMesh.receiveShadow = true;
      floorsGroup.add(roomMesh);
    }

    // Floating Blueprint Room Label (Room Name + sq ft + flooring)
    const label = buildBlueprintRoomLabel(tracker.trackGeo, tracker.trackMat, tracker.trackTex, room);
    if (label) blueprintGroup.add(label);
  }

  // 3. Perimeter Walls + Exterior Windows & Walkout Sliding Glass Door (in exteriorGroup)
  const centroidX = footprint.reduce((acc, p) => acc + p[0], 0) / footprint.length;
  const centroidY = footprint.reduce((acc, p) => acc + p[1], 0) / footprint.length;
  const usedExtOpenings = new Set<string>();

  for (const pw of shell.perimeterWalls ?? []) {
    const dx = pw.x2 - pw.x1;
    const dy = pw.y2 - pw.y1;
    const lenIn = Math.hypot(dx, dy);
    if (lenIn < 1) continue;

    const nzX = -dy / lenIn;
    const nzY = dx / lenIn;
    const midX = (pw.x1 + pw.x2) * 0.5;
    const midY = (pw.y1 + pw.y2) * 0.5;
    const inwardSign = (centroidX - midX) * nzX + (centroidY - midY) * nzY >= 0 ? 1 : -1;

    const spans: WallOpeningSpan[] = [];
    for (const op of shell.exteriorOpenings ?? []) {
      const matchById = op.wallId && op.wallId === pw.id;
      const proj = distPointToSegment(op.x, op.y, pw.x1, pw.y1, pw.x2, pw.y2);
      const matchByGeo = !usedExtOpenings.has(op.id) && proj.dist <= Math.max(14, pw.thickness + 6);
      if (matchById || matchByGeo) {
        usedExtOpenings.add(op.id);
        const centerDist = proj.t * proj.length;
        const halfW = (op.width || 36) * 0.5;
        const sillIn = op.kind === 'sliding_door' ? 0 : (op.sillHeight ?? 42);
        const headIn = sillIn + (op.height || (op.kind === 'sliding_door' ? 80 : 44));
        spans.push({
          startDist: centerDist - halfW,
          endDist: centerDist + halfW,
          sillIn,
          headIn,
          kind: op.kind,
          widthIn: op.width,
          heightIn: op.height,
          isExterior: true,
          label: op.label,
        });
      }
    }

    const built = buildCraftedWall(
      tracker.trackGeo,
      mats,
      pw.x1,
      pw.y1,
      pw.x2,
      pw.y2,
      pw.thickness || 5.91,
      joistH,
      mats.perimeterDrywall,
      spans,
      {
        isPerimeter: true,
        cutHeightIn: PERIMETER_CUTAWAY_IN,
        hasFrostLedge: pw.hasFrostLedge,
        ledgeHeightIn: pw.ledgeHeight ?? 40,
        ledgeDepthIn: pw.ledgeDepth ?? 6,
        inwardSign,
      },
    );
    exteriorGroup.add(built.group);
    exteriorCutawayParts.push(built.parts);
    blueprintGroup.add(built.blueprintGroup);
  }

  // 4. Existing Stacked-Stone Fireplace + Mantel (in exteriorGroup)
  if (shell.fireplace) {
    const fp = shell.fireplace;
    exteriorGroup.add(
      buildFireplace(
        tracker.trackGeo,
        mats,
        fp.x,
        fp.y,
        fp.width || 66,
        fp.depth || 15,
        fp.height || joistH,
        fp.rotationDeg ?? -90,
      ),
    );
  }

  // 5. Interior Renovation Partition Walls + Doors (French Glass, Sliding Barn Door, Solid-Core, Bifold)
  const kitchenRooms = (plan.rooms ?? []).filter(
    (r) =>
      r.category === 'kitchen' ||
      r.name.toLowerCase().includes('pantry') ||
      r.name.toLowerCase().includes('butler'),
  );
  const usedIntOpenings = new Set<string>();

  for (const w of plan.walls ?? []) {
    const lenIn = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
    if (lenIn < 1) continue;
    const wallH = w.height ?? finishedCeilH;

    const spans: WallOpeningSpan[] = [];
    let hasBarnDoorHint = false;

    for (const op of plan.openings ?? []) {
      if (usedIntOpenings.has(op.id)) continue;
      const proj = distPointToSegment(op.x, op.y, w.x1, w.y1, w.x2, w.y2);
      if (proj.dist <= Math.max(9, (w.thickness || 4.5) + 4) && proj.t > 0.01 && proj.t < 0.99) {
        usedIntOpenings.add(op.id);
        const cDist = proj.t * proj.length;
        const halfW = (op.width || 32) * 0.5;
        if (op.kind === 'pocket_door') {
          const idLow = (op.id || '').toLowerCase();
          const nearKitchenPantry =
            idLow.includes('butler') ||
            idLow.includes('pantry') ||
            kitchenRooms.some(
              (kr) => kr.labelPos && Math.hypot(kr.labelPos[0] - op.x, kr.labelPos[1] - op.y) < 110,
            );
          if (nearKitchenPantry) hasBarnDoorHint = true;
        }
        spans.push({
          startDist: cDist - halfW,
          endDist: cDist + halfW,
          sillIn: 0,
          headIn: Math.min(wallH - 4, op.height || 80),
          kind: op.kind,
          swing: op.swing,
          widthIn: op.width,
          heightIn: op.height || 80,
          isExterior: false,
          notes: op.notes,
        });
      }
    }

    const wallMat = w.isAcousticInsulated ? mats.acousticDrywall : mats.interiorDrywall;
    const built = buildCraftedWall(
      tracker.trackGeo,
      mats,
      w.x1,
      w.y1,
      w.x2,
      w.y2,
      w.thickness || 4.5,
      wallH,
      wallMat,
      spans,
      {
        isPerimeter: false,
        cutHeightIn: CUTAWAY_WALL_IN,
        isBarnDoorHint: hasBarnDoorHint,
      },
    );
    interiorWallsGroup.add(built.group);
    interiorCutawayParts.push(built.parts);
    blueprintGroup.add(built.blueprintGroup);
  }

  // 6. All 5 Structural Steel Lally Columns (auto-encased if <= 6.5" from wall or kitchen island!)
  const islands = (plan.fixtures ?? []).filter((f) => (f.kind || '').toLowerCase() === 'island');
  for (const pole of shell.structuralPoles ?? []) {
    let minDist = Infinity;
    for (const w of plan.walls ?? []) {
      minDist = Math.min(minDist, distPointToSegment(pole.x, pole.y, w.x1, w.y1, w.x2, w.y2).dist);
    }
    for (const pw of shell.perimeterWalls ?? []) {
      minDist = Math.min(minDist, distPointToSegment(pole.x, pole.y, pw.x1, pw.y1, pw.x2, pw.y2).dist);
    }
    for (const isl of islands) {
      const dx = Math.abs(pole.x - isl.x) - isl.width * 0.5;
      const dy = Math.abs(pole.y - isl.y) - isl.depth * 0.5;
      const dIsl = Math.hypot(Math.max(0, dx), Math.max(0, dy));
      minDist = Math.min(minDist, dIsl);
    }

    const isEncased = minDist <= 6.5;
    const isCurtainPole =
      pole.id.toLowerCase().includes('curtain') || pole.name.toLowerCase().includes('curtain');
    const poleH = inToM(joistH);
    const px = inToM(pole.x);
    const pz = inToM(pole.y);

    if (isEncased) {
      // Split drywall wrap into lower (0..42") & upper (42"..joistH) for crisp Cutaway!
      const cutH = inToM(CUTAWAY_WALL_IN);
      const lowWrap = makeBox(tracker.trackGeo, inToM(7.2), cutH, inToM(7.2), mats.poleEncased, true, true);
      lowWrap.position.set(px, cutH * 0.5, pz);
      const baseTrim = makeBox(tracker.trackGeo, inToM(8.2), inToM(4.5), inToM(8.2), mats.baseboard, false, true);
      baseTrim.position.set(px, inToM(2.25), pz);
      normalPolesGroup.add(lowWrap, baseTrim);

      const upH = poleH - cutH;
      const upWrap = makeBox(tracker.trackGeo, inToM(7.2), upH, inToM(7.2), mats.poleEncased, true, true);
      upWrap.position.set(px, cutH + upH * 0.5, pz);
      normalPolesGroup.add(upWrap);
      encasedPoleUpperParts.push(upWrap);

      const cap = makeBox(tracker.trackGeo, inToM(7.5), inToM(0.8), inToM(7.5), mats.cutawayCap, false, false);
      cap.position.set(px, cutH + inToM(0.4), pz);
      normalPolesGroup.add(cap);
      encasedPoleCutCaps.push(cap);
    } else {
      const rad = inToM((pole.diameter || 4) * 0.5);
      const cyl = new THREE.Mesh(
        tracker.trackGeo(new THREE.CylinderGeometry(rad, rad, poleH, 20)),
        isCurtainPole ? mats.poleBlack : mats.safetyPole,
      );
      cyl.position.set(px, poleH * 0.5, pz);
      cyl.castShadow = true;
      cyl.receiveShadow = true;
      const basePlate = makeBox(tracker.trackGeo, inToM(6.8), inToM(0.8), inToM(6.8), mats.steelBeam, false, true);
      basePlate.position.set(px, inToM(0.4), pz);
      normalPolesGroup.add(cyl, basePlate);
    }

    // X-Ray glowing column indicator (Emerald = Encased, Coral = Exposed!)
    const xrayMat = isEncased ? mats.xrayPoleEncased : mats.xrayPoleExposed;
    const xCyl = new THREE.Mesh(
      tracker.trackGeo(new THREE.CylinderGeometry(inToM(2.8), inToM(2.8), poleH, 18)),
      xrayMat,
    );
    xCyl.position.set(px, poleH * 0.5, pz);
    const xHalo = new THREE.Mesh(
      tracker.trackGeo(new THREE.RingGeometry(inToM(5), inToM(8.5), 28)),
      xrayMat,
    );
    xHalo.rotation.x = -Math.PI * 0.5;
    xHalo.position.set(px, 0.025, pz);
    xrayGroup.add(xCyl, xHalo);

    // Highlight Dining Pole ±8" laser verification halo in X-Ray mode
    if ((pole.uncertaintyInches ?? 0) >= 4) {
      const uncR = inToM(pole.uncertaintyInches ?? 8);
      const uncRing = new THREE.Mesh(
        tracker.trackGeo(new THREE.RingGeometry(uncR - 0.03, uncR, 36)),
        mats.blueprintPerimeterTape,
      );
      uncRing.rotation.x = -Math.PI * 0.5;
      uncRing.position.set(px, 0.028, pz);
      xrayGroup.add(uncRing);
    }
  }

  // 7. Overhead GenieClip Ceiling (105.5") + Warm 2700K Recessed Downlights + 6000K RYOPT Skylights + Soffits
  const ceilMesh = new THREE.Mesh(tracker.trackGeo(new THREE.ShapeGeometry(slabShape)), mats.ceilingDrywall);
  ceilMesh.rotation.x = -Math.PI * 0.5;
  ceilMesh.position.y = inToM(finishedCeilH);
  ceilMesh.receiveShadow = true;
  ceilingGroup.add(ceilMesh);

  // Soffit bulkheads on ceiling in Full mode, AND exposed glowing beams + HVAC trunks in X-Ray mode!
  for (const obs of shell.ceilingObstructions ?? []) {
    ceilingGroup.add(buildOverheadObstruction(tracker.trackGeo, mats, obs, joistH, 'soffit'));
    xrayGroup.add(buildOverheadObstruction(tracker.trackGeo, mats, obs, joistH, 'xray'));
  }

  // Warm 2700K Recessed Downlight Trim Rings + Glowing 6000K RYOPT Skylight Panels in windowless kitchens/baths
  const trimGeo = tracker.trackGeo(new THREE.CylinderGeometry(inToM(3.4), inToM(3.4), inToM(0.45), 16));
  const lensGeo = tracker.trackGeo(new THREE.CylinderGeometry(inToM(2.4), inToM(2.4), inToM(0.55), 16));
  const ceilLightY = inToM(finishedCeilH - 0.28);

  const addDownlight = (xIn: number, yIn: number) => {
    const trim = new THREE.Mesh(trimGeo, mats.recessedTrim);
    trim.position.set(inToM(xIn), ceilLightY, inToM(yIn));
    const lens = new THREE.Mesh(lensGeo, mats.recessedGlow);
    lens.position.set(inToM(xIn), ceilLightY - 0.002, inToM(yIn));
    ceilingGroup.add(trim, lens);
  };

  for (const room of plan.rooms ?? []) {
    if (!room.labelPos || room.category === 'mechanical') continue;
    const [lx, ly] = room.labelPos;
    const cat = (room.category || '').toLowerCase();

    // Windowless Kitchen / Bathroom / Powder => crisp glowing 6000K RYOPT Skylight Panel!
    if (cat === 'kitchen' || cat === 'bathroom' || cat === 'powder') {
      const skyW = cat === 'kitchen' ? inToM(48) : inToM(30);
      const skyD = cat === 'kitchen' ? inToM(26) : inToM(18);
      const frame = makeBox(tracker.trackGeo, skyW + inToM(3), inToM(1.4), skyD + inToM(3), mats.skylightFrame, false, false);
      frame.position.set(inToM(lx), ceilLightY + inToM(0.4), inToM(ly));
      const panel = makeBox(tracker.trackGeo, skyW, inToM(0.6), skyD, mats.skylightGlow, false, false);
      panel.position.set(inToM(lx), ceilLightY - inToM(0.25), inToM(ly));
      ceilingGroup.add(frame, panel);
    }

    // Recessed warm 2700K downlights (multi-point array for large rooms)
    if (room.areaSqFt >= 140) {
      const span = 44;
      addDownlight(lx - span, ly - span * 0.6);
      addDownlight(lx + span, ly - span * 0.6);
      addDownlight(lx - span, ly + span * 0.6);
      addDownlight(lx + span, ly + span * 0.6);
    } else if (room.areaSqFt >= 60) {
      addDownlight(lx - 26, ly);
      addDownlight(lx + 26, ly);
    } else {
      addDownlight(lx, ly);
    }
  }

  // 8. MEP Equipment + X-Ray Clearance Volumes
  const { mepGroup, xrayMepGroup } = buildMepSystems(tracker.trackGeo, mats, shell, plan);
  xrayGroup.add(xrayMepGroup);

  // 9. High-Craft Renovation Furniture & Millwork
  for (const fix of plan.fixtures ?? []) {
    furnitureGroup.add(buildCraftedFixture(tracker.trackGeo, mats, fix));
  }

  root.add(
    exteriorGroup,
    perimeterTicksGroup,
    floorsGroup,
    stairGroup,
    interiorWallsGroup,
    normalPolesGroup,
    mepGroup,
    furnitureGroup,
    ceilingGroup,
    blueprintGroup,
    xrayGroup,
  );

  // ---- Live Interactive Visualization State Controller ----
  let viewStyle: ViewStyleMode = opts.viewStyle;
  let hideExterior = opts.hideExteriorWalls;
  let globalOpacity = THREE.MathUtils.clamp(opts.opacity, 0.08, 1.0);
  let showCeilingPref = opts.showCeiling;
  let lastCamWorldY = 8.0;
  let lastCamMode: 'orbit' | 'walk' | 'vr' | 'ar' = 'orbit';

  const applyCeilingRule = () => {
    if (viewStyle !== 'full' || !showCeilingPref) {
      ceilingGroup.visible = false;
      return;
    }
    if (lastCamMode === 'walk' || lastCamMode === 'vr' || lastCamMode === 'ar') {
      ceilingGroup.visible = true;
    } else {
      // Orbit mode: auto-hide ceiling above 8ft (96"), reveal when camera descends inside rooms!
      ceilingGroup.visible = lastCamWorldY < inToM(96);
    }
  };

  const syncAllVisualState = () => {
    const isCutaway = viewStyle === 'cutaway';
    const isBlueprint = viewStyle === 'blueprint';
    const isXray = viewStyle === 'xray';

    // Exterior shell vs AR Passthrough alignment ticks
    exteriorGroup.visible = !hideExterior && !isBlueprint;
    perimeterTicksGroup.visible = hideExterior || isBlueprint;

    // Blueprint mode hides opaque walls/furniture/stairs/mep and displays glowing floor-tape + labels + 16% glass walls!
    interiorWallsGroup.visible = !isBlueprint;
    furnitureGroup.visible = !isBlueprint;
    normalPolesGroup.visible = !isBlueprint && !isXray;
    stairGroup.visible = !isBlueprint;
    mepGroup.visible = !isBlueprint;
    floorsGroup.visible = !isBlueprint;

    blueprintGroup.visible = isBlueprint;
    xrayGroup.visible = isXray;

    // Cutaway vs Full/X-Ray upper wall sections & dark architectural cut-caps
    for (const p of interiorCutawayParts) {
      p.upperGroup.visible = !isCutaway;
      p.cutawayCapGroup.visible = isCutaway;
      p.fullCapGroup.visible = !isCutaway;
    }
    for (const p of exteriorCutawayParts) {
      p.upperGroup.visible = !isCutaway;
      p.cutawayCapGroup.visible = isCutaway;
      p.fullCapGroup.visible = !isCutaway;
    }
    for (const up of encasedPoleUpperParts) up.visible = !isCutaway;
    for (const cap of encasedPoleCutCaps) cap.visible = isCutaway;

    // Apply AR Opacity & X-Ray Wall Translucency cleanly without breaking opaque depthWrite when alpha >= 0.99!
    for (const rec of mats.records) {
      if (rec.category === 'blueprint' || rec.category === 'xray') {
        rec.material.opacity = rec.baseOpacity * Math.max(0.45, globalOpacity);
        continue;
      }

      let mult = globalOpacity;
      if (isXray) {
        if (rec.category === 'wall' || rec.category === 'exterior') {
          mult = globalOpacity * 0.28;
        } else if (rec.category === 'furniture') {
          mult = globalOpacity * 0.55;
        }
      }

      const targetOpacity = THREE.MathUtils.clamp(rec.baseOpacity * mult, 0.04, 1.0);
      const isOpaqueNow = !rec.baseTransparent && targetOpacity >= 0.99;

      rec.material.transparent = !isOpaqueNow;
      rec.material.opacity = targetOpacity;
      rec.material.depthWrite = isOpaqueNow ? rec.baseDepthWrite : false;
      rec.material.needsUpdate = true;
    }

    applyCeilingRule();
  };

  syncAllVisualState();

  return {
    root,
    setViewStyle(mode: ViewStyleMode) {
      if (viewStyle === mode) return;
      viewStyle = mode;
      syncAllVisualState();
    },
    setHideExteriorWalls(hide: boolean) {
      if (hideExterior === hide) return;
      hideExterior = hide;
      syncAllVisualState();
    },
    setOpacity(alpha: number) {
      const clamped = THREE.MathUtils.clamp(alpha, 0.08, 1.0);
      if (Math.abs(clamped - globalOpacity) < 0.002) return;
      globalOpacity = clamped;
      syncAllVisualState();
    },
    updateCeilingVisibility(cameraWorldY: number, mode: 'orbit' | 'walk' | 'vr' | 'ar') {
      lastCamWorldY = cameraWorldY;
      lastCamMode = mode;
      applyCeilingRule();
    },
    dispose() {
      tracker.dispose();
      mats.dispose();
    },
  };
}
