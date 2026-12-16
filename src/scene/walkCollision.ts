import type {
  BasementShell,
  FlooringMaterial,
  FloorPlan,
  RoomTeleportPreset,
  RoomZone,
  WalkTelemetry,
} from '../types';
import { INCH_TO_M, M_TO_INCH, inToM, mToIn } from './materials';

/** 5'8" (68") standing eye height reference in inches */
export const WALKER_HEIGHT_IN = 68;
/** 15" physical collision core diameter (7.5" radius) so 28"-36" interior doors pass smoothly */
export const WALKER_CORE_RADIUS_IN = 7.5;
export const WALKER_CORE_RADIUS_M = WALKER_CORE_RADIUS_IN * INCH_TO_M;

export interface CarvedWallCollider {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  halfThick: number;
  label: string;
}

export interface CircleCollider {
  x: number;
  y: number;
  r: number;
  label: string;
}

export interface ObbCollider {
  x: number;
  y: number;
  hw: number;
  hd: number;
  cos: number;
  sin: number;
  height: number;
  elevationZ: number;
  label: string;
}

export interface WalkColliderSet {
  walls: CarvedWallCollider[];
  poles: CircleCollider[];
  obbs: ObbCollider[];
  boundsW: number;
  boundsH: number;
}

interface PortalDef {
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
}

interface RawWallDef {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
  label: string;
  isStairSouth?: boolean;
}

export function distPointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { dist: number; t: number; cx: number; cy: number; length: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return { dist: Math.hypot(px - x1, py - y1), t: 0, cx: x1, cy: y1, length: 0 };
  }
  const length = Math.sqrt(lenSq);
  const rawT = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return { dist: Math.hypot(px - cx, py - cy), t, cx, cy, length };
}

export function pointInPolygon(x: number, y: number, polygon: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function normAngle180(deg: number): number {
  let a = deg % 180;
  if (a < 0) a += 180;
  return a;
}

function angleDiff180(a: number, b: number): number {
  const d = Math.abs(normAngle180(a) - normAngle180(b));
  return Math.min(d, 180 - d);
}

function carveSegmentByPortals(
  w: RawWallDef,
  portals: PortalDef[],
  extraHalfCarve: number,
): CarvedWallCollider[] {
  const dx = w.x2 - w.x1;
  const dy = w.y2 - w.y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return [];

  const wallDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const halfThick = Math.max(1.5, (w.thickness || 4.5) * 0.5);
  const maxPerp = Math.max(9.0, (w.thickness || 4.5) * 1.35);

  const cuts: [number, number][] = [];
  for (const op of portals) {
    if (op.height < WALKER_HEIGHT_IN) continue;
    if (angleDiff180(wallDeg, op.rotationDeg) > 38) continue;
    const proj = distPointToSegment(op.x, op.y, w.x1, w.y1, w.x2, w.y2);
    if (proj.dist > maxPerp) continue;

    const tRaw = ((op.x - w.x1) * dx + (op.y - w.y1) * dy) / (len * len);
    const halfSpanT = (op.width * 0.5 + extraHalfCarve) / len;
    const t0 = Math.max(0, tRaw - halfSpanT);
    const t1 = Math.min(1, tRaw + halfSpanT);
    if (t1 > t0 + 1e-4) {
      cuts.push([t0, t1]);
    }
  }

  if (cuts.length === 0) {
    return [{ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, halfThick, label: w.label }];
  }

  cuts.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [cuts[0]];
  for (let i = 1; i < cuts.length; i++) {
    const prev = merged[merged.length - 1];
    if (cuts[i][0] <= prev[1] + 1e-4) {
      prev[1] = Math.max(prev[1], cuts[i][1]);
    } else {
      merged.push([cuts[i][0], cuts[i][1]]);
    }
  }

  const out: CarvedWallCollider[] = [];
  let cursor = 0;
  for (const [c0, c1] of merged) {
    if (c0 - cursor > 0.002 && (c0 - cursor) * len >= 1.5) {
      out.push({
        x1: w.x1 + dx * cursor,
        y1: w.y1 + dy * cursor,
        x2: w.x1 + dx * c0,
        y2: w.y1 + dy * c0,
        halfThick,
        label: w.label,
      });
    }
    cursor = Math.max(cursor, c1);
  }
  if (1 - cursor > 0.002 && (1 - cursor) * len >= 1.5) {
    out.push({
      x1: w.x1 + dx * cursor,
      y1: w.y1 + dy * cursor,
      x2: w.x2,
      y2: w.y2,
      halfThick,
      label: w.label,
    });
  }
  return out;
}

let cachedColliderKey: {
  shell: BasementShell;
  plan: FloorPlan;
  sig: string;
  set: WalkColliderSet;
} | null = null;

function planColliderSignature(plan: FloorPlan): string {
  const wSig = (plan.walls ?? []).map((w) => `${w.x1},${w.y1},${w.x2},${w.y2}`).join(';');
  const oSig = (plan.openings ?? [])
    .map((o) => `${o.x},${o.y},${o.width},${o.rotationDeg}`)
    .join(';');
  const fSig = (plan.fixtures ?? [])
    .map((f) => `${f.x},${f.y},${f.width},${f.depth},${f.rotationDeg}`)
    .join(';');
  return `${plan.id}|${wSig}|${oSig}|${fSig}`;
}

export function buildWalkColliders(shell: BasementShell, plan: FloorPlan): WalkColliderSet {
  const sig = planColliderSignature(plan);
  if (
    cachedColliderKey &&
    cachedColliderKey.shell === shell &&
    cachedColliderKey.plan === plan &&
    cachedColliderKey.sig === sig
  ) {
    return cachedColliderKey.set;
  }

  const rawWalls: RawWallDef[] = [];

  for (const pw of shell.perimeterWalls ?? []) {
    rawWalls.push({
      x1: pw.x1,
      y1: pw.y1,
      x2: pw.x2,
      y2: pw.y2,
      thickness: pw.thickness ?? 5.91,
      label: pw.label || 'Exterior Wall',
    });
  }

  for (const iw of plan.walls ?? []) {
    rawWalls.push({
      x1: iw.x1,
      y1: iw.y1,
      x2: iw.x2,
      y2: iw.y2,
      thickness: iw.thickness ?? 4.5,
      label: 'Interior Wall',
    });
  }

  const s = shell.stairs;
  if (s) {
    const sx0 = s.x;
    const sx1 = s.x + s.width;
    const sy0 = s.y;
    const sy1 = s.y + s.height;
    const midY = sy0 + s.height * 0.48;

    rawWalls.push(
      { x1: sx0, y1: sy0, x2: sx0, y2: sy1, thickness: 4.5, label: 'Stair Enclosure' },
      { x1: sx1, y1: sy0, x2: sx1, y2: sy1, thickness: 4.5, label: 'Stair Enclosure' },
      { x1: sx0, y1: midY, x2: sx1, y2: midY, thickness: 4.0, label: 'Stair Stringer' },
      {
        x1: sx0,
        y1: sy1,
        x2: sx1,
        y2: sy1,
        thickness: 4.5,
        label: 'Stair South Wall',
        isStairSouth: true,
      },
    );
  }

  const walkPortals: PortalDef[] = [];
  for (const op of plan.openings ?? []) {
    walkPortals.push({
      x: op.x,
      y: op.y,
      width: op.width ?? 32,
      height: op.height ?? 80,
      rotationDeg: op.rotationDeg ?? 0,
    });
  }
  for (const eo of shell.exteriorOpenings ?? []) {
    if (eo.kind === 'sliding_door') {
      walkPortals.push({
        x: eo.x,
        y: eo.y,
        width: eo.width ?? 72,
        height: eo.height ?? 80,
        rotationDeg: eo.rotationDeg ?? 0,
      });
    }
  }

  const stairSouthPortals: PortalDef[] = [...walkPortals];
  if (s?.existingUnderStairDoor) {
    stairSouthPortals.push({
      x: s.existingUnderStairDoor.x,
      y: s.existingUnderStairDoor.y,
      width: s.existingUnderStairDoor.width ?? 30,
      height: s.existingUnderStairDoor.height ?? 78,
      rotationDeg: 0,
    });
  }

  const walls: CarvedWallCollider[] = [];
  for (const rw of rawWalls) {
    const portals = rw.isStairSouth ? stairSouthPortals : walkPortals;
    walls.push(...carveSegmentByPortals(rw, portals, 1.0));
  }

  const poles: CircleCollider[] = (shell.structuralPoles ?? []).map((p) => ({
    x: p.x,
    y: p.y,
    r: Math.max(2.0, (p.diameter ?? 4) * 0.5),
    label: p.name || 'Structural Pole',
  }));

  const obbs: ObbCollider[] = [];
  const addObb = (
    x: number,
    y: number,
    w: number,
    d: number,
    rotDeg: number,
    height: number,
    elevationZ: number,
    label: string,
  ) => {
    // 5'8" (68") clearance rule: elevated units >= 68" (e.g., 78" Elevated ERV) are walkable underneath!
    if (elevationZ >= WALKER_HEIGHT_IN) return;
    if (height <= 3) return;
    const rad = (rotDeg * Math.PI) / 180;
    obbs.push({
      x,
      y,
      hw: Math.max(2, w * 0.5),
      hd: Math.max(2, d * 0.5),
      cos: Math.cos(rad),
      sin: Math.sin(rad),
      height,
      elevationZ,
      label,
    });
  };

  if (shell.fireplace) {
    const fp = shell.fireplace;
    addObb(fp.x, fp.y, fp.width, fp.depth, fp.rotationDeg ?? 0, fp.height ?? 108, 0, 'Stone Fireplace');
  }

  if (shell.mep?.furnace) {
    const f = shell.mep.furnace;
    addObb(
      f.x,
      f.y,
      f.width ?? 30,
      f.depth ?? 28,
      f.rotationDeg ?? 0,
      f.height ?? 72,
      0,
      f.label || 'Furnace',
    );
  }
  if (shell.mep?.waterHeater) {
    const wh = shell.mep.waterHeater;
    const dia = wh.diameter ?? 28;
    poles.push({ x: wh.x, y: wh.y, r: dia * 0.5, label: wh.label || 'Water Heater' });
  }
  if (shell.mep?.sumpPump) {
    const sp = shell.mep.sumpPump;
    poles.push({ x: sp.x, y: sp.y, r: (sp.diameter ?? 20) * 0.45, label: sp.label || 'Sump Pump' });
  }
  if (shell.mep?.erv && (shell.mep.erv.zBottom ?? 78) < WALKER_HEIGHT_IN) {
    const erv = shell.mep.erv;
    addObb(
      erv.x,
      erv.y,
      erv.width,
      erv.depth,
      erv.rotationDeg ?? 0,
      (erv.zTop ?? 98) - (erv.zBottom ?? 78),
      erv.zBottom ?? 78,
      'ERV',
    );
  }

  for (const fix of plan.fixtures ?? []) {
    const kind = (fix.kind || '').toLowerCase();
    // Walk-in showers, rugs, wall-mounted thin electrical panels, and wall-mounted high TVs don't block floor
    if (kind === 'shower' || kind === 'rug' || kind === 'subpanel') continue;
    const elev = fix.elevationZ ?? 0;
    if (kind === 'tv' && elev >= 18) continue;
    const h = fix.height ?? 36;
    addObb(
      fix.x,
      fix.y,
      fix.width,
      fix.depth,
      fix.rotationDeg ?? 0,
      h,
      elev,
      fix.label || fix.kind.replace(/_/g, ' '),
    );
  }

  const set: WalkColliderSet = {
    walls,
    poles,
    obbs,
    boundsW: shell.bounds?.width ?? 667.82,
    boundsH: shell.bounds?.height ?? 661.82,
  };
  cachedColliderKey = { shell, plan, sig, set };
  return set;
}

function projectOutOnce(
  x: number,
  y: number,
  colliders: WalkColliderSet,
  radius: number,
): { x: number; y: number; hit: string | null } {
  let px = x;
  let py = y;
  let hit: string | null = null;

  for (const w of colliders.walls) {
    const minDist = radius + w.halfThick;
    const res = distPointToSegment(px, py, w.x1, w.y1, w.x2, w.y2);
    if (res.dist < minDist) {
      hit = w.label;
      if (res.dist > 1e-4) {
        const push = minDist - res.dist;
        px += ((px - res.cx) / res.dist) * push;
        py += ((py - res.cy) / res.dist) * push;
      } else {
        const dx = w.x2 - w.x1;
        const dy = w.y2 - w.y1;
        const l = Math.hypot(dx, dy) || 1;
        px += (-dy / l) * minDist;
        py += (dx / l) * minDist;
      }
    }
  }

  for (const c of colliders.poles) {
    const minDist = radius + c.r;
    const dx = px - c.x;
    const dy = py - c.y;
    const dist = Math.hypot(dx, dy);
    if (dist < minDist) {
      hit = c.label;
      if (dist > 1e-4) {
        const push = minDist - dist;
        px += (dx / dist) * push;
        py += (dy / dist) * push;
      } else {
        px += minDist;
      }
    }
  }

  const obbRad = radius * 0.85;
  for (const box of colliders.obbs) {
    const dx = px - box.x;
    const dy = py - box.y;
    const lx = dx * box.cos + dy * box.sin;
    const ly = -dx * box.sin + dy * box.cos;

    const clampedX = Math.max(-box.hw, Math.min(box.hw, lx));
    const clampedY = Math.max(-box.hd, Math.min(box.hd, ly));
    const diffX = lx - clampedX;
    const diffY = ly - clampedY;
    const dist = Math.hypot(diffX, diffY);

    if (dist < obbRad) {
      hit = box.label;
      let pushLx = 0;
      let pushLy = 0;
      if (dist > 1e-4) {
        const push = obbRad - dist;
        pushLx = (diffX / dist) * push;
        pushLy = (diffY / dist) * push;
      } else {
        const penX = box.hw - Math.abs(lx);
        const penY = box.hd - Math.abs(ly);
        if (penX < penY) {
          pushLx = (lx >= 0 ? 1 : -1) * (penX + obbRad);
        } else {
          pushLy = (ly >= 0 ? 1 : -1) * (penY + obbRad);
        }
      }
      px += pushLx * box.cos - pushLy * box.sin;
      py += pushLx * box.sin + pushLy * box.cos;
    }
  }

  // Clamp within extended walkout patio + interior envelope
  px = Math.max(-140, Math.min(colliders.boundsW - 4, px));
  py = Math.max(4, Math.min(colliders.boundsH + 40, py));

  return { x: px, y: py, hit };
}

function isCleanInteriorWalkPoint(
  shell: BasementShell,
  plan: FloorPlan,
  colliders: WalkColliderSet,
  x: number,
  y: number,
  extraBuffer = 0.75,
): boolean {
  const rooms = plan.rooms ?? [];
  if (rooms.length > 0) {
    let containingRoom: RoomZone | null = null;
    for (const r of rooms) {
      if (r.polygon && r.polygon.length >= 3 && pointInPolygon(x, y, r.polygon)) {
        containingRoom = r;
        break;
      }
    }
    if (!containingRoom) return false;
    if (typeof containingRoom.areaSqFt === 'number' && containingRoom.areaSqFt < 10) {
      return false;
    }
  } else {
    if (x < 12 || x > colliders.boundsW - 12 || y < 12 || y > colliders.boundsH - 12) {
      return false;
    }
  }

  const s = shell.stairs;
  if (s) {
    if (
      x >= s.x - 2 &&
      x <= s.x + s.width + 2 &&
      y >= s.y - 2 &&
      y <= s.y + s.height * 0.52
    ) {
      return false;
    }
  }

  return projectOutOnce(x, y, colliders, WALKER_CORE_RADIUS_IN + extraBuffer).hit === null;
}

function snapToNearestWalkableIn(
  shell: BasementShell,
  plan: FloorPlan,
  targetX: number,
  targetY: number,
): { x: number; y: number } {
  const colliders = buildWalkColliders(shell, plan);

  if (isCleanInteriorWalkPoint(shell, plan, colliders, targetX, targetY, 0.5)) {
    return { x: targetX, y: targetY };
  }

  let px = targetX;
  let py = targetY;
  for (let iter = 0; iter < 10; iter++) {
    const res = projectOutOnce(px, py, colliders, WALKER_CORE_RADIUS_IN + 0.75);
    px = res.x;
    py = res.y;
    if (!res.hit) break;
  }
  if (
    Math.hypot(px - targetX, py - targetY) <= 48 &&
    isCleanInteriorWalkPoint(shell, plan, colliders, px, py, 0.5)
  ) {
    return { x: px, y: py };
  }

  for (let radius = 8; radius <= 168; radius += 8) {
    let bestPt: { x: number; y: number } | null = null;
    let bestDist = Infinity;
    const angles = 16;
    for (let k = 0; k < angles; k++) {
      const a = (k / angles) * Math.PI * 2;
      let cx = targetX + Math.cos(a) * radius;
      let cy = targetY + Math.sin(a) * radius;
      for (let nudge = 0; nudge < 2; nudge++) {
        const res = projectOutOnce(cx, cy, colliders, WALKER_CORE_RADIUS_IN + 0.75);
        cx = res.x;
        cy = res.y;
        if (!res.hit) break;
      }
      if (isCleanInteriorWalkPoint(shell, plan, colliders, cx, cy, 0.5)) {
        const d = Math.hypot(cx - targetX, cy - targetY);
        if (d < bestDist) {
          bestDist = d;
          bestPt = { x: cx, y: cy };
        }
      }
    }
    if (bestPt) return bestPt;
  }

  const rooms = (plan.rooms ?? [])
    .filter((r) => Array.isArray(r.labelPos) && r.labelPos.length === 2 && (r.areaSqFt ?? 20) >= 15)
    .sort(
      (a, b) =>
        Math.hypot(a.labelPos[0] - targetX, a.labelPos[1] - targetY) -
        Math.hypot(b.labelPos[0] - targetX, b.labelPos[1] - targetY),
    );

  const offsets: [number, number][] = [
    [0, 0],
    [24, 0],
    [-24, 0],
    [0, 24],
    [0, -24],
    [36, 36],
    [-36, 36],
    [36, -36],
    [-36, -36],
  ];
  for (const r of rooms) {
    for (const [ox, oy] of offsets) {
      let cx = r.labelPos[0] + ox;
      let cy = r.labelPos[1] + oy;
      for (let nudge = 0; nudge < 4; nudge++) {
        const res = projectOutOnce(cx, cy, colliders, WALKER_CORE_RADIUS_IN + 0.75);
        cx = res.x;
        cy = res.y;
        if (!res.hit) break;
      }
      if (isCleanInteriorWalkPoint(shell, plan, colliders, cx, cy, 0.25)) {
        return { x: cx, y: cy };
      }
    }
  }

  return { x: px, y: py };
}

/**
 * Advances the 5'8" walker in meter-space (worldX = East, worldZ = South) with smooth
 * doorway-carved wall sliding, furniture OBB collision, and 78" Walk-Under ERV clearance.
 */
export function resolveWalkStepMeters(
  shell: BasementShell,
  plan: FloorPlan,
  fromXM: number,
  fromZM: number,
  toXM: number,
  toZM: number,
  noclip = false,
): { xM: number; zM: number; blockedBy: string | null } {
  const fromX = fromXM * M_TO_INCH;
  const fromY = fromZM * M_TO_INCH;
  const toX = toXM * M_TO_INCH;
  const toY = toZM * M_TO_INCH;

  const bw = shell.bounds?.width ?? 667.82;
  const bh = shell.bounds?.height ?? 661.82;

  if (noclip) {
    return {
      xM: Math.max(-140, Math.min(bw + 48, toX)) * INCH_TO_M,
      zM: Math.max(-36, Math.min(bh + 60, toY)) * INCH_TO_M,
      blockedBy: null,
    };
  }

  const colliders = buildWalkColliders(shell, plan);
  const clampedToX = Math.max(-140, Math.min(bw + 48, toX));
  const clampedToY = Math.max(-36, Math.min(bh + 60, toY));
  const totalDist = Math.hypot(clampedToX - fromX, clampedToY - fromY);
  const steps = Math.max(1, Math.ceil(totalDist / 2.5));
  const subDx = (clampedToX - fromX) / steps;
  const subDy = (clampedToY - fromY) / steps;

  let cx = fromX;
  let cy = fromY;
  let lastBlocked: string | null = null;

  for (let s = 1; s <= steps; s++) {
    let nx = cx + subDx;
    let ny = cy + subDy;

    for (let iter = 0; iter < 3; iter++) {
      const p = projectOutOnce(nx, ny, colliders, WALKER_CORE_RADIUS_IN);
      nx = p.x;
      ny = p.y;
      if (p.hit) lastBlocked = p.hit;
    }
    cx = nx;
    cy = ny;
  }

  return {
    xM: cx * INCH_TO_M,
    zM: cy * INCH_TO_M,
    blockedBy: lastBlocked,
  };
}

/**
 * Guarantees a safe, unobstructed interior standing position in meters when switching plans
 * mid-walk or teleporting onto the minimap.
 */
export function snapToSafeWalkableMeters(
  shell: BasementShell,
  plan: FloorPlan,
  targetXM: number,
  targetZM: number,
): { xM: number; zM: number } {
  const snapped = snapToNearestWalkableIn(shell, plan, mToIn(targetXM), mToIn(targetZM));
  return {
    xM: inToM(snapped.x),
    zM: inToM(snapped.y),
  };
}

/**
 * Computes Three.js Y-up camera yaw (where yaw=0 looks North / -Z, +PI/2 looks West / -X, -PI/2 looks East / +X)
 * from origin (fromXIn, fromYIn) toward target (lookXIn, lookYIn).
 */
function lookYawRad(fromXIn: number, fromYIn: number, lookXIn: number, lookYIn: number): number {
  const dx = lookXIn - fromXIn;
  const dz = lookYIn - fromYIn;
  if (Math.hypot(dx, dz) < 1e-3) return 0;
  return Math.atan2(-dx, -dz);
}

/**
 * Generates clean, collision-verified meter-space quick-jump room presets for the active plan.
 */
export function getRoomSpawnPresetsMeters(
  shell: BasementShell,
  plan: FloorPlan,
): RoomTeleportPreset[] {
  const rooms = plan.rooms ?? [];
  const presets: RoomTeleportPreset[] = [];

  const addPreset = (
    id: string,
    label: string,
    xIn: number,
    yIn: number,
    lookXIn: number,
    lookYIn: number,
  ) => {
    const pt = snapToNearestWalkableIn(shell, plan, xIn, yIn);
    presets.push({
      id,
      label,
      xM: inToM(pt.x),
      zM: inToM(pt.y),
      yawRad: lookYawRad(pt.x, pt.y, lookXIn, lookYIn),
    });
  };

  // 1. Bottom of Stairs Landing looking West-Southwest into the basement
  const landing = shell.stairs?.northLandingBox;
  const stX = landing ? landing.x + landing.width * 0.5 : 304;
  const stY = landing ? landing.y + landing.height * 0.5 : 174;
  addPreset('stairs', 'Stairs', stX, stY, 160, 260);

  // 2. Kitchen (if present)
  const kitchen = rooms.find((r) => r.category === 'kitchen');
  if (kitchen?.labelPos) {
    addPreset('kitchen', 'Kitchen', kitchen.labelPos[0], kitchen.labelPos[1], kitchen.labelPos[0] - 40, kitchen.labelPos[1] + 80);
  } else {
    addPreset('kitchen', 'Kitchen', 155, 195, 130, 320);
  }

  // 3. Fireplace / Great Room
  const fpX = shell.fireplace?.x ?? 51.4;
  const fpY = shell.fireplace?.y ?? 369.6;
  const living = rooms
    .filter((r) => r.category === 'living' && Array.isArray(r.labelPos))
    .sort((a, b) => (b.areaSqFt ?? 0) - (a.areaSqFt ?? 0))[0];
  addPreset(
    'fireplace',
    'Fireplace',
    living?.labelPos?.[0] ?? 155,
    living?.labelPos?.[1] ?? 350,
    fpX,
    fpY,
  );

  // 4. Walkout Entry / Dining looking toward West Sliding Door & South Windows
  const sliding = (shell.exteriorOpenings ?? []).find((o) => o.kind === 'sliding_door');
  const dining = rooms.find((r) => r.category === 'dining' || r.category === 'entry');
  addPreset(
    'walkout',
    'Walkout',
    dining?.labelPos?.[0] ?? 125,
    dining?.labelPos?.[1] ?? 555,
    sliding?.x ?? 3,
    sliding?.y ?? 558,
  );

  // 5. Office (if present)
  const office = rooms
    .filter((r) => r.category === 'office' && Array.isArray(r.labelPos))
    .sort((a, b) => (b.areaSqFt ?? 0) - (a.areaSqFt ?? 0))[0];
  if (office) {
    addPreset(
      'office',
      'Office',
      office.labelPos[0],
      office.labelPos[1],
      office.labelPos[0],
      office.labelPos[1] + 90,
    );
  }

  // 6. Master Bedroom (if present)
  const master = rooms
    .filter((r) => r.category === 'bedroom' && Array.isArray(r.labelPos))
    .sort((a, b) => (b.areaSqFt ?? 0) - (a.areaSqFt ?? 0))[0];
  if (master) {
    addPreset(
      'master',
      'Master',
      master.labelPos[0],
      master.labelPos[1],
      master.labelPos[0],
      master.labelPos[1] + 95,
    );
  }

  // 7. Bathroom (if present)
  const bath = rooms
    .filter((r) => r.category === 'bathroom' && Array.isArray(r.labelPos))
    .sort((a, b) => (b.areaSqFt ?? 0) - (a.areaSqFt ?? 0))[0];
  if (bath) {
    addPreset('bath', 'Bath', bath.labelPos[0], bath.labelPos[1], bath.labelPos[0] + 45, bath.labelPos[1]);
  }

  // 8. Under ERV (6'-6" Walk-Under Mechanical Zone looking East toward Furnace & Water Heater)
  const erv = shell.mep?.erv;
  const ervX = erv?.x ?? 126.5;
  const ervY = erv?.y ?? 47.0;
  addPreset('erv', 'Under ERV', ervX, ervY, ervX + 95, ervY + 8);

  return presets;
}

/**
 * Reports exact room identity, flooring, area, and real overhead ceiling headroom at (xM, zM):
 * - 6'-6" (78") Walk-Under ERV beneath (126.5, 47)
 * - 8'-1" (97") HVAC Trunk beneath north HVAC trunk
 * - 8'-2" (98") Steel I-Beam beneath steel I-beams / header beams
 * - 8'-9.5" (105.5") GenieClip Ceiling elsewhere
 */
export function queryWalkTelemetryMeters(
  shell: BasementShell,
  plan: FloorPlan,
  xM: number,
  zM: number,
): WalkTelemetry {
  const xIn = mToIn(xM);
  const yIn = mToIn(zM);

  let roomName = 'Open Basement';
  let category = 'open';
  let flooring: FlooringMaterial | 'open' = 'open';
  let areaSqFt = 0;

  for (const room of plan.rooms ?? []) {
    if (room.polygon && room.polygon.length >= 3 && pointInPolygon(xIn, yIn, room.polygon)) {
      roomName = room.name;
      category = room.category || 'open';
      flooring = room.flooring || 'concrete';
      areaSqFt = room.areaSqFt ?? 0;
      break;
    }
  }

  const joistHeight = shell.bounds?.slabToJoistHeight ?? 108;
  const genieDrop = shell.bounds?.genieClipDrop ?? 2.5;

  let ceilingHeightIn = joistHeight - genieDrop; // 105.5" => 8'-9.5"
  let ceilingLabel = 'GenieClip Ceiling';

  // 1. Check Elevated Walk-Under ERV (zBottom = 78" => 6'-6")
  const erv = shell.mep?.erv;
  if (erv) {
    const halfW = (erv.width ?? 24) * 0.5 + 2;
    const halfD = (erv.depth ?? 22) * 0.5 + 2;
    if (Math.abs(xIn - erv.x) <= halfW && Math.abs(yIn - erv.y) <= halfD) {
      const ervBottom = erv.zBottom ?? 78;
      if (ervBottom < ceilingHeightIn) {
        ceilingHeightIn = ervBottom;
        ceilingLabel = erv.walkUnderClear !== false ? 'Walk-Under ERV' : 'Overhead ERV';
      }
    }
  }

  // 2. Check Overhead Steel I-Beams, Header Beams, and Twin HVAC Trunks
  for (const obs of shell.ceilingObstructions ?? []) {
    const { dist, t, length } = distPointToSegment(xIn, yIn, obs.x1, obs.y1, obs.x2, obs.y2);
    const halfSpan = (obs.width ?? 8) * 0.5 + 2.5;
    if (length > 0 && t >= -0.02 && t <= 1.02 && dist <= halfSpan) {
      const obsClear = obs.bottomHeightFromSlab ?? joistHeight - (obs.dropBelowJoists ?? 10);
      if (obsClear < ceilingHeightIn) {
        ceilingHeightIn = obsClear;
        if (obs.kind === 'hvac_trunk') {
          ceilingLabel = 'HVAC Trunk';
        } else if (obs.kind === 'header_beam') {
          ceilingLabel = 'Steel I-Beam';
        } else {
          ceilingLabel = 'Steel I-Beam';
        }
      }
    }
  }

  return {
    roomName,
    category,
    flooring,
    areaSqFt,
    ceilingHeightIn: Math.max(0, Math.round(ceilingHeightIn * 2) / 2),
    ceilingLabel,
    xIn: Math.round(xIn * 10) / 10,
    yIn: Math.round(yIn * 10) / 10,
  };
}
