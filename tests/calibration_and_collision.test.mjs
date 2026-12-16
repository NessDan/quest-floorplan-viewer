import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as THREE from 'three';
import { build as esbuild } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT_DIR, 'node_modules', '.cache', 'qfp-tests');

async function loadTsModule(relPath) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const safeName = relPath.replace(/[^a-zA-Z0-9_-]/g, '_') + '.mjs';
  const outfile = path.join(CACHE_DIR, safeName);
  await esbuild({
    entryPoints: [path.join(ROOT_DIR, relPath)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    external: ['three', 'three/*'],
    logLevel: 'silent',
  });
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

const dataMod = await loadTsModule('src/data/index.ts');
const calibMod = await loadTsModule('src/xr/xrCalibration.ts');
const walkMod = await loadTsModule('src/scene/walkCollision.ts');

const {
  SHELL_DATA,
  BUILT_IN_PLANS,
  CRITIQUES_BY_ID,
  LANDMARKS,
  LANDMARKS_BY_ID,
  CALIBRATION_PAIR_PRESETS,
  formatInchesAsFeetInches,
  getLandmarkPairDistance,
  FEATURED_PLAN_IDS,
  classifyPlanGroup,
  parseUploadedFloorPlanJson,
} = dataMod;

const {
  CALIBRATION_STORAGE_KEY,
  solveTwoPointCalibration,
  solveOnePointCalibration,
  transformPlanPointByPose,
  inverseTransformWorldPointByPose,
  applyCalibrationPoseToGroup,
  loadSavedCalibration,
  saveCalibration,
  landmarkToMeters,
} = calibMod;

const {
  resolveWalkStepMeters,
  snapToSafeWalkableMeters,
  getRoomSpawnPresetsMeters,
  queryWalkTelemetryMeters,
} = walkMod;

const INCH_TO_M = 0.0254;

describe('Foundation Data Integrity & Public Privacy', () => {
  it('ships calibrated shell geometry and all 15 exact floorplan IDs ranked c2 #1 first', () => {
    assert.equal(SHELL_DATA.units, 'inches');
    assert.equal(SHELL_DATA.perimeterWalls.length, 12);
    assert.equal(SHELL_DATA.exteriorOpenings.length, 7);
    assert.equal(SHELL_DATA.structuralPoles.length, 5);
    assert.equal(SHELL_DATA.ceilingObstructions.length, 6);
    assert.equal(SHELL_DATA.photoPins, undefined);
    assert.equal(SHELL_DATA.laserChecklist, undefined);

    const expectedIds = [
      'v0-current-empty',
      'v1-nessdan',
      'v2-nessdan',
      'v3-family',
      'v4-nessdan',
      'v5-nessdan',
      'v5b-nessdan',
      'v6-nessdan',
      'v7-nessdan',
      'v8-ai-refined',
      'v9-ai-acoustic-loft',
      'v10-ai-independent-suite',
      'c1-clean-sunlit-hearth',
      'c2-clean-west-sanctuary',
      'c3-clean-central-gallery',
    ];
    assert.equal(BUILT_IN_PLANS.length, 15);
    assert.equal(BUILT_IN_PLANS[0].id, 'c2-clean-west-sanctuary');

    const allowedAuthors = new Set(['existing', 'nessdan', 'family', 'ai', 'clean-v0']);
    const allowedIdRx =
      /^(?:v0-current-empty|v[1-7]b?-(?:nessdan|family)|v(?:8|9|10)-ai-[a-z-]+|c[1-3]-clean-[a-z-]+)$/;
    const actualIdSet = new Set(BUILT_IN_PLANS.map((p) => p.id));
    for (const plan of BUILT_IN_PLANS) {
      assert.match(plan.id, allowedIdRx, `Unexpected public plan ID: ${plan.id}`);
      assert.ok(allowedAuthors.has(plan.author), `Unexpected public author: ${plan.author}`);
    }
    for (const id of expectedIds) {
      assert.ok(actualIdSet.has(id), `Missing required plan ID: ${id}`);
      assert.ok(CRITIQUES_BY_ID[id], `Missing critique entry for: ${id}`);
    }

    for (const fid of FEATURED_PLAN_IDS) {
      assert.ok(actualIdSet.has(fid), `Featured plan ID missing: ${fid}`);
    }
  });

  it('defines all 8 plain-English physical landmarks inside shell bounds and 4 calibration pair presets', () => {
    const expectedLandmarks = [
      'stairs_nw',
      'stairs_ne',
      'fireplace_center',
      'walkout_door',
      'sw_corner',
      'nw_mech_corner',
      'pole_furnace',
      'pole_fireplace',
    ];
    const compassRx = /\b(?:NW|NE|SW|SE|North|South|East|West)\b/i;
    assert.equal(LANDMARKS.length, 8);
    for (const id of expectedLandmarks) {
      const lm = LANDMARKS_BY_ID[id];
      assert.ok(lm, `Missing landmark ${id}`);
      assert.ok(lm.xIn > 0 && lm.xIn < SHELL_DATA.bounds.width);
      assert.ok(lm.yIn > 0 && lm.yIn < SHELL_DATA.bounds.height);
      assert.ok(lm.whereInRoom && lm.whereInRoom.trim().length > 0, `Empty whereInRoom on ${id}`);
      assert.ok(lm.exactSpot && lm.exactSpot.trim().length > 0, `Empty exactSpot on ${id}`);
      assert.ok(lm.description && lm.description.trim().length > 0, `Empty description on ${id}`);
      assert.doesNotMatch(lm.label, compassRx, `Compass jargon in label for ${id}: ${lm.label}`);
      assert.doesNotMatch(
        lm.shortLabel,
        compassRx,
        `Compass jargon in shortLabel for ${id}: ${lm.shortLabel}`,
      );
      assert.doesNotMatch(
        lm.whereInRoom,
        compassRx,
        `Compass jargon in whereInRoom for ${id}: ${lm.whereInRoom}`,
      );
      assert.doesNotMatch(
        lm.exactSpot,
        compassRx,
        `Compass jargon in exactSpot for ${id}: ${lm.exactSpot}`,
      );
      assert.doesNotMatch(
        lm.description,
        compassRx,
        `Compass jargon in description for ${id}: ${lm.description}`,
      );
    }

    assert.equal(formatInchesAsFeetInches(167.83), `14'-0"`);
    assert.equal(formatInchesAsFeetInches(195.53), `16'-4"`);
    assert.equal(formatInchesAsFeetInches(165), `13'-9"`);
    assert.equal(formatInchesAsFeetInches(277), `23'-1"`);
    assert.equal(formatInchesAsFeetInches(11.6), `1'-0"`);

    assert.equal(CALIBRATION_PAIR_PRESETS.length, 4);
    const expectedPresetDistances = {
      'fireplace-walkout': `16'-4"`,
      'fireplace-pole': `14'-0"`,
      'two-poles': `13'-9"`,
      'stairs-fireplace': `23'-1"`,
    };
    for (const preset of CALIBRATION_PAIR_PRESETS) {
      assert.ok(LANDMARKS_BY_ID[preset.landmarkA], `Invalid landmarkA in ${preset.id}`);
      assert.ok(LANDMARKS_BY_ID[preset.landmarkB], `Invalid landmarkB in ${preset.id}`);
      assert.notEqual(preset.landmarkA, preset.landmarkB, `Duplicate landmarks in ${preset.id}`);
      assert.doesNotMatch(preset.label, compassRx);
      assert.doesNotMatch(preset.shortLabel, compassRx);
      assert.doesNotMatch(preset.summary, compassRx);
      const dist = getLandmarkPairDistance(preset.landmarkA, preset.landmarkB);
      assert.equal(dist.feetInches, expectedPresetDistances[preset.id]);
      assert.ok(Math.abs(dist.meters - dist.inches * INCH_TO_M) < 1e-9);
    }
  });

  it('classifies plan groups and parses/validates uploaded Studio FloorPlan JSON', () => {
    const byId = Object.fromEntries(BUILT_IN_PLANS.map((p) => [p.id, p]));
    assert.equal(classifyPlanGroup(byId['c2-clean-west-sanctuary']), 'clean-v0');
    assert.equal(classifyPlanGroup(byId['v9-ai-acoustic-loft']), 'ai');
    assert.equal(classifyPlanGroup(byId['v7-nessdan']), 'family');
    assert.equal(classifyPlanGroup(byId['v3-family']), 'family');
    assert.equal(classifyPlanGroup(byId['v0-current-empty']), 'shell');

    const uploaded = parseUploadedFloorPlanJson(
      JSON.stringify({
        id: 'v11-test-concept',
        name: 'v11 Custom Test',
        walls: [{ x1: 100, y1: 100, x2: 220, y2: 100 }],
        rooms: [
          {
            name: 'Studio',
            polygon: [
              [100, 100],
              [220, 100],
              [220, 220],
              [100, 220],
            ],
            flooring: 'carpet',
          },
        ],
      }),
    );
    assert.equal(uploaded.id, 'v11-test-concept');
    assert.equal(uploaded.author, 'custom');
    assert.equal(classifyPlanGroup(uploaded), 'custom');
    assert.equal(uploaded.rooms[0].areaSqFt, 100);
    assert.deepEqual(uploaded.rooms[0].labelPos, [160, 160]);

    assert.throws(() => parseUploadedFloorPlanJson('{bad json'), /parse JSON/i);
    assert.throws(() => parseUploadedFloorPlanJson('{}'), /at least one entry/i);
  });

  it('passes public-repo privacy audit across generated data, scripts, and docs', () => {
    const filesToScan = [
      'src/data/shellData.ts',
      'src/data/plansData.ts',
      'src/data/critiquesData.ts',
      'src/data/landmarks.ts',
      'src/data/index.ts',
      'AGENTS.md',
      'README.md',
    ];
    const extraTerms = (process.env.PRIVACY_BLOCKLIST ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));

    const genericForbidden = [
      /\.(?:jpg|jpeg|png|dxf|txt)\b/i,
      /[A-Z]:\\Users\\/i,
      /\/Users\/[^\s/]+/i,
      /\.\.\/[\w-]+\/data/i,
      /\b\d{3,5}\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?:St|Rd|Ave|Dr|Ln|Blvd|Ct|Way|Pl|Twp)\b/,
      ...extraTerms,
    ];
    for (const rel of filesToScan) {
      const raw = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      for (const rx of genericForbidden) {
        const m = raw.match(rx);
        assert.equal(m, null, `Privacy leak in ${rel}: matched ${rx} -> "${m?.[0]}"`);
      }
    }
  });
});

describe('2-Point & 1-Point WebXR Landmark Calibration Solver', () => {
  it('aligns Landmark A identically and Landmark B along exact heading across arbitrary yaw/translation', () => {
    const lmA = LANDMARKS_BY_ID.stairs_nw;
    const lmB = LANDMARKS_BY_ID.fireplace_center;
    const aM = landmarkToMeters(lmA);
    const bM = landmarkToMeters(lmB);
    const planDist = Math.hypot(bM.xM - aM.xM, bM.zM - aM.zM);

    const testAnglesDeg = [0, 37.5, 90, -132.4, 179.9];
    for (const deg of testAnglesDeg) {
      const trueYaw = (deg * Math.PI) / 180;
      const trueOrigin = [1.45, -0.02, -3.18];
      const truePose = { position: trueOrigin, rotationY: trueYaw, scale: 1.0, errorMeters: 0 };

      const worldHitA = transformPlanPointByPose(aM, truePose);
      const worldHitB = transformPlanPointByPose(bM, truePose);

      const solved = solveTwoPointCalibration(lmA, lmB, worldHitA, worldHitB);
      assert.equal(solved.scale, 1.0);
      assert.ok(solved.errorMeters < 1e-9, `Expected ~0 error, got ${solved.errorMeters}`);

      // Verify exact match with Three.js Object3D world matrix
      const group = new THREE.Group();
      applyCalibrationPoseToGroup(group, solved);

      const mappedA = new THREE.Vector3(aM.xM, 0, aM.zM).applyMatrix4(group.matrixWorld);
      const mappedB = new THREE.Vector3(bM.xM, 0, bM.zM).applyMatrix4(group.matrixWorld);

      assert.ok(mappedA.distanceTo(new THREE.Vector3(...worldHitA)) < 1e-6);
      assert.ok(mappedB.distanceTo(new THREE.Vector3(...worldHitB)) < 1e-6);

      // Verify inverse transform round-trip
      const backA = inverseTransformWorldPointByPose(worldHitA, solved);
      assert.ok(Math.abs(backA[0] - aM.xM) < 1e-6);
      assert.ok(Math.abs(backA[2] - aM.zM) < 1e-6);
    }

    // Verify distance residual reporting when real click is 12cm farther than canonical distance
    const worldA = [0, 0, 0];
    const worldB = [planDist + 0.12, 0, 0];
    const noisy = solveTwoPointCalibration(lmA, lmB, worldA, worldB);
    assert.equal(noisy.scale, 1.0);
    assert.ok(Math.abs(noisy.errorMeters - 0.12) < 1e-6);
    const mappedNoisyA = transformPlanPointByPose(aM, noisy);
    assert.ok(Math.hypot(mappedNoisyA[0], mappedNoisyA[2]) < 1e-9);
  });

  it('supports 1-point placement and localStorage calibration persistence round-trip', () => {
    const lmA = LANDMARKS_BY_ID.walkout_door;
    const pose = solveOnePointCalibration(lmA, [2.5, 0.01, -1.2], Math.PI / 3);
    const mapped = transformPlanPointByPose(landmarkToMeters(lmA), pose);
    assert.ok(Math.abs(mapped[0] - 2.5) < 1e-9);
    assert.ok(Math.abs(mapped[1] - 0.01) < 1e-9);
    assert.ok(Math.abs(mapped[2] - -1.2) < 1e-9);

    const backing = new Map();
    const mockStorage = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => backing.set(k, String(v)),
    };

    const stateToSave = {
      mode: 'two-point',
      landmarkA: 'stairs_nw',
      landmarkB: 'fireplace_center',
      pose,
      locked: true,
      hideExteriorWallsInAr: true,
      opacity: 0.78,
      depthOcclusion: true,
      wallHeightFt: 9,
    };
    assert.equal(saveCalibration(stateToSave, mockStorage), true);
    assert.ok(backing.has(CALIBRATION_STORAGE_KEY));

    const loaded = loadSavedCalibration(mockStorage);
    assert.deepEqual(loaded, stateToSave);

    // Corrupt storage falls back cleanly without throwing
    backing.set(CALIBRATION_STORAGE_KEY, '{corrupt');
    const fallback = loadSavedCalibration(mockStorage);
    assert.equal(fallback.mode, 'two-point');
    assert.equal(fallback.pose, null);
    assert.equal(fallback.locked, false);
  });
});

describe('5\'8" Meter-Space Walk Collision, Safe Plan-Switch Snap & Headroom Telemetry', () => {
  const byId = Object.fromEntries(BUILT_IN_PLANS.map((p) => [p.id, p]));
  const c2 = byId['c2-clean-west-sanctuary'];
  const v0 = byId['v0-current-empty'];

  it('blocks solid walls while letting the walker pass cleanly through carved doorways', () => {
    // Sump pump north wall in v0 runs y=594.87, x=526.86..664.86 with a 33.1" door at x=582.69
    const solidX = 635 * INCH_TO_M;
    const startZ = 560 * INCH_TO_M;
    const targetZ = 625 * INCH_TO_M;

    const blockedStep = resolveWalkStepMeters(SHELL_DATA, v0, solidX, startZ, solidX, targetZ);
    assert.ok(blockedStep.blockedBy !== null, 'Solid wall should block walker');
    assert.ok(blockedStep.zM < 594 * INCH_TO_M, 'Walker should remain North of solid wall');

    const doorX = 582.69 * INCH_TO_M;
    const passStep = resolveWalkStepMeters(SHELL_DATA, v0, doorX, startZ, doorX, targetZ);
    assert.ok(
      passStep.zM > 610 * INCH_TO_M,
      `Walker should pass through carved Sump doorway, ended at y=${(passStep.zM / INCH_TO_M).toFixed(1)}"`,
    );
  });

  it('allows walking under the 78" Elevated ERV and reports accurate overhead clearances', () => {
    const ervX = SHELL_DATA.mep.erv.x * INCH_TO_M;
    const ervZ = SHELL_DATA.mep.erv.y * INCH_TO_M;

    const underErvStep = resolveWalkStepMeters(
      SHELL_DATA,
      v0,
      ervX,
      (SHELL_DATA.mep.erv.y + 36) * INCH_TO_M,
      ervX,
      ervZ,
    );
    assert.equal(underErvStep.blockedBy, null, '78" Walk-Under ERV must not block 5\'8" walker');

    const ervTelemetry = queryWalkTelemetryMeters(SHELL_DATA, v0, ervX, ervZ);
    assert.equal(ervTelemetry.ceilingHeightIn, 78);
    assert.match(ervTelemetry.ceilingLabel, /ERV/i);

    const hvacTelemetry = queryWalkTelemetryMeters(SHELL_DATA, v0, 196 * INCH_TO_M, 200 * INCH_TO_M);
    assert.equal(hvacTelemetry.ceilingHeightIn, 97);
    assert.match(hvacTelemetry.ceilingLabel, /HVAC/i);

    const beamTelemetry = queryWalkTelemetryMeters(SHELL_DATA, v0, 404.8 * INCH_TO_M, 420 * INCH_TO_M);
    assert.equal(beamTelemetry.ceilingHeightIn, 98);
    assert.match(beamTelemetry.ceilingLabel, /Beam/i);

    const openTelemetry = queryWalkTelemetryMeters(SHELL_DATA, c2, 130 * INCH_TO_M, 360 * INCH_TO_M);
    assert.equal(openTelemetry.ceilingHeightIn, 105.5);
    assert.match(openTelemetry.ceilingLabel, /GenieClip/i);
  });

  it('safely snaps standing position across ALL 15 plan switches without trapping inside walls', () => {
    // Test snapping from points that collide with walls/furniture in various plans
    const probePointsIn = [
      [223.9, 338.9], // Right on Fireplace Pole / central beam spine
      [350, 500],     // Mid-south interior wall zone
      [165, 360],     // West living zone
    ];

    for (const plan of BUILT_IN_PLANS) {
      for (const [xIn, yIn] of probePointsIn) {
        const snapped = snapToSafeWalkableMeters(SHELL_DATA, plan, xIn * INCH_TO_M, yIn * INCH_TO_M);
        assert.ok(Number.isFinite(snapped.xM) && Number.isFinite(snapped.zM));
        const verify = resolveWalkStepMeters(
          SHELL_DATA,
          plan,
          snapped.xM,
          snapped.zM,
          snapped.xM,
          snapped.zM,
        );
        assert.equal(
          verify.blockedBy,
          null,
          `Snapped point in ${plan.id} from (${xIn},${yIn}) still collided with ${verify.blockedBy}`,
        );
      }
    }
  });

  it('produces valid walkable room teleport presets for c2 and v0', () => {
    const presetsC2 = getRoomSpawnPresetsMeters(SHELL_DATA, c2);
    assert.ok(presetsC2.length >= 6);
    for (const p of presetsC2) {
      assert.ok(Number.isFinite(p.xM) && Number.isFinite(p.zM) && Number.isFinite(p.yawRad));
    }

    const presetsV0 = getRoomSpawnPresetsMeters(SHELL_DATA, v0);
    assert.ok(presetsV0.length >= 4);
  });
});
