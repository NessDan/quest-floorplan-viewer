import type {
  Fixture,
  FlooringMaterial,
  FloorPlan,
  Opening,
  PlanGroupId,
  RoomZone,
  WallSegment,
} from '../types';
import { CRITIQUES_BY_ID } from './critiquesData';
import {
  CALIBRATION_PAIR_PRESETS,
  formatInchesAsFeetInches,
  getLandmarkPairDistance,
  LANDMARKS,
  LANDMARKS_BY_ID,
} from './landmarks';
import { BUILT_IN_PLANS } from './plansData';
import { SHELL_DATA } from './shellData';

export {
  SHELL_DATA,
  BUILT_IN_PLANS,
  CRITIQUES_BY_ID,
  LANDMARKS,
  LANDMARKS_BY_ID,
  CALIBRATION_PAIR_PRESETS,
  formatInchesAsFeetInches,
  getLandmarkPairDistance,
};

export const FEATURED_PLAN_IDS: readonly string[] = [
  'c2-clean-west-sanctuary',
  'c1-clean-sunlit-hearth',
  'c3-clean-central-gallery',
  'v9-ai-acoustic-loft',
  'v10-ai-independent-suite',
  'v8-ai-refined',
  'v7-nessdan',
  'v0-current-empty',
];

const BUILT_IN_ID_SET = new Set(BUILT_IN_PLANS.map((p) => p.id));

export function classifyPlanGroup(plan: FloorPlan): PlanGroupId {
  if (plan.author === 'custom' || plan.sourceType === 'uploaded-json') {
    return 'custom';
  }
  if (plan.id === 'v0-current-empty' || plan.author === 'existing') {
    return 'shell';
  }
  if (plan.author === 'clean-v0' || /^c\d+-/.test(plan.id)) {
    return 'clean-v0';
  }
  if (plan.author === 'ai' || /^v(?:8|9|10)-/.test(plan.id)) {
    return 'ai';
  }
  if (
    plan.author === 'nessdan' ||
    plan.author === 'family' ||
    /^v[1-7]b?-/.test(plan.id)
  ) {
    return 'family';
  }
  return BUILT_IN_ID_SET.has(plan.id) ? 'family' : 'custom';
}

const VALID_FLOORING: ReadonlySet<string> = new Set<FlooringMaterial>([
  'carpet',
  'laminate',
  'tile',
  'concrete',
]);

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function computePolygonAreaSqFt(poly: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.round((Math.abs(sum) * 0.5 / 144) * 10) / 10;
}

function computeCentroid(poly: [number, number][]): [number, number] {
  let sx = 0;
  let sy = 0;
  for (const [x, y] of poly) {
    sx += x;
    sy += y;
  }
  const n = Math.max(1, poly.length);
  return [sx / n, sy / n];
}

function validateWall(raw: unknown, idx: number): WallSegment {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid wall entry at index ${idx}.`);
  }
  const w = raw as Record<string, unknown>;
  if (
    !isFiniteNumber(w.x1) ||
    !isFiniteNumber(w.y1) ||
    !isFiniteNumber(w.x2) ||
    !isFiniteNumber(w.y2)
  ) {
    throw new Error(`Wall at index ${idx} is missing numeric x1/y1/x2/y2 coordinates.`);
  }
  return {
    id: typeof w.id === 'string' && w.id.trim() ? w.id : `w_${idx + 1}`,
    x1: w.x1,
    y1: w.y1,
    x2: w.x2,
    y2: w.y2,
    thickness: isFiniteNumber(w.thickness) && w.thickness > 0 ? w.thickness : 4.5,
    ...(isFiniteNumber(w.height) && w.height > 0 ? { height: w.height } : {}),
    ...(typeof w.isAcousticInsulated === 'boolean'
      ? { isAcousticInsulated: w.isAcousticInsulated }
      : {}),
    ...(typeof w.hidesBeamId === 'string' ? { hidesBeamId: w.hidesBeamId } : {}),
    ...(typeof w.notes === 'string' ? { notes: w.notes } : {}),
  };
}

function validateOpening(raw: unknown, idx: number): Opening {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid opening entry at index ${idx}.`);
  }
  const o = raw as Record<string, unknown>;
  if (!isFiniteNumber(o.x) || !isFiniteNumber(o.y) || !isFiniteNumber(o.width)) {
    throw new Error(`Opening at index ${idx} requires numeric x, y, and width.`);
  }
  return {
    id: typeof o.id === 'string' && o.id.trim() ? o.id : `op_${idx + 1}`,
    kind: typeof o.kind === 'string' && o.kind.trim() ? o.kind : 'door',
    x: o.x,
    y: o.y,
    width: o.width,
    height: isFiniteNumber(o.height) && o.height > 0 ? o.height : 80,
    rotationDeg: isFiniteNumber(o.rotationDeg) ? o.rotationDeg : 0,
    ...(typeof o.swing === 'string' ? { swing: o.swing } : {}),
    ...(typeof o.isSolidCoreAcoustic === 'boolean'
      ? { isSolidCoreAcoustic: o.isSolidCoreAcoustic }
      : {}),
    ...(typeof o.notes === 'string' ? { notes: o.notes } : {}),
  };
}

function validateRoom(raw: unknown, idx: number): RoomZone {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid room entry at index ${idx}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.polygon) || r.polygon.length < 3) {
    throw new Error(`Room at index ${idx} must have a polygon with at least 3 vertices.`);
  }
  const polygon: [number, number][] = r.polygon.map((pt, ptIdx) => {
    if (!Array.isArray(pt) || pt.length < 2 || !isFiniteNumber(pt[0]) || !isFiniteNumber(pt[1])) {
      throw new Error(`Room ${idx} polygon point ${ptIdx} must be [number, number].`);
    }
    return [pt[0], pt[1]];
  });

  const labelPos: [number, number] =
    Array.isArray(r.labelPos) &&
    r.labelPos.length >= 2 &&
    isFiniteNumber(r.labelPos[0]) &&
    isFiniteNumber(r.labelPos[1])
      ? [r.labelPos[0], r.labelPos[1]]
      : computeCentroid(polygon);

  const flooring: FlooringMaterial =
    typeof r.flooring === 'string' && VALID_FLOORING.has(r.flooring)
      ? (r.flooring as FlooringMaterial)
      : 'laminate';

  return {
    id: typeof r.id === 'string' && r.id.trim() ? r.id : `r_${idx + 1}`,
    name: typeof r.name === 'string' && r.name.trim() ? r.name : `Room ${idx + 1}`,
    category: typeof r.category === 'string' && r.category.trim() ? r.category : 'living',
    polygon,
    labelPos,
    flooring,
    areaSqFt: isFiniteNumber(r.areaSqFt) && r.areaSqFt > 0 ? r.areaSqFt : computePolygonAreaSqFt(polygon),
    ...(typeof r.notes === 'string' ? { notes: r.notes } : {}),
  };
}

function validateFixture(raw: unknown, idx: number): Fixture {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid fixture entry at index ${idx}.`);
  }
  const f = raw as Record<string, unknown>;
  if (!isFiniteNumber(f.x) || !isFiniteNumber(f.y)) {
    throw new Error(`Fixture at index ${idx} requires numeric x and y coordinates.`);
  }
  return {
    id: typeof f.id === 'string' && f.id.trim() ? f.id : `fx_${idx + 1}`,
    kind: typeof f.kind === 'string' && f.kind.trim() ? f.kind : 'counter',
    ...(typeof f.label === 'string' ? { label: f.label } : {}),
    x: f.x,
    y: f.y,
    width: isFiniteNumber(f.width) && f.width > 0 ? f.width : 24,
    depth: isFiniteNumber(f.depth) && f.depth > 0 ? f.depth : 24,
    height: isFiniteNumber(f.height) && f.height > 0 ? f.height : 36,
    ...(isFiniteNumber(f.elevationZ) ? { elevationZ: f.elevationZ } : {}),
    rotationDeg: isFiniteNumber(f.rotationDeg) ? f.rotationDeg : 0,
    ...(typeof f.notes === 'string' ? { notes: f.notes } : {}),
  };
}

/**
 * Parses and validates an uploaded FloorPlan JSON string (such as a Studio plan export).
 * Throws a descriptive Error if JSON syntax or required spatial geometry is invalid.
 */
export function parseUploadedFloorPlanJson(text: string): FloorPlan {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Syntax error';
    throw new Error(`Could not parse JSON file: ${msg}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('FloorPlan JSON must be a top-level object.');
  }

  const raw = parsed as Record<string, unknown>;
  const rawWalls = Array.isArray(raw.walls) ? raw.walls : [];
  const rawRooms = Array.isArray(raw.rooms) ? raw.rooms : [];
  const rawOpenings = Array.isArray(raw.openings) ? raw.openings : [];
  const rawFixtures = Array.isArray(raw.fixtures) ? raw.fixtures : [];

  if (rawWalls.length === 0 && rawRooms.length === 0) {
    throw new Error('FloorPlan JSON must contain at least one entry in "walls" or "rooms".');
  }

  const walls = rawWalls.map((w, i) => validateWall(w, i));
  const rooms = rawRooms.map((r, i) => validateRoom(r, i));
  const openings = rawOpenings.map((o, i) => validateOpening(o, i));
  const fixtures = rawFixtures.map((f, i) => validateFixture(f, i));

  const rawId =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `custom-plan-${Date.now()}`;
  const safeId = BUILT_IN_ID_SET.has(rawId) ? `custom-${rawId}-${Date.now().toString(36)}` : rawId;

  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : 'Uploaded Studio Floorplan';

  const summary =
    typeof raw.summary === 'string' && raw.summary.trim()
      ? raw.summary.trim()
      : `Custom uploaded floorplan with ${rooms.length} room(s) and ${walls.length} wall segment(s).`;

  const designNotes: string | string[] =
    Array.isArray(raw.designNotes)
      ? raw.designNotes.filter((n): n is string => typeof n === 'string')
      : typeof raw.designNotes === 'string'
        ? raw.designNotes
        : [];

  return {
    id: safeId,
    name,
    author: 'custom',
    versionOrder: isFiniteNumber(raw.versionOrder) ? raw.versionOrder : 99,
    sourceType: 'uploaded-json',
    summary,
    designNotes,
    walls,
    openings,
    rooms,
    fixtures,
  };
}
