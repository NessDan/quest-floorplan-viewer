#!/usr/bin/env node
/**
 * Syncs canonical shell, 15 floorplans, and impartial critic summaries from an
 * external CAD/Studio data directory into privacy-scrubbed TypeScript modules
 * under src/data/.
 *
 * Usage:
 *   FLOORPLAN_SOURCE_DIR=/path/to/studio/data npm run sync:plans
 *
 * Optional environment variables (kept outside version control):
 *   FLOORPLAN_REDACT_MAP   JSON array of [pattern, replacement] pairs for local redaction
 *   PRIVACY_BLOCKLIST      Comma-separated extra case-insensitive terms to forbid in output
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DATA_DIR = path.join(ROOT_DIR, 'src', 'data');

const PUBLIC_PLAN_NAMES = {
  'v0-current-empty': 'v0 — Current Empty Shell',
  'v1-nessdan': 'v1 — First Concept (2 Bed + Wet Bar)',
  'v2-nessdan': 'v2 — First Suite Layout (East Wall Kitchen)',
  'v3-family': 'v3 — Family Guest & Pantry Concept',
  'v4-nessdan': 'v4 — First Powder Room + Laundry Split',
  'v5-nessdan': 'v5 — Corner Pantry + East-of-Stairs Powder',
  'v5b-nessdan': 'v5b — South-of-Stairs Powder + Wet Room',
  'v6-nessdan': 'v6 — Island Sink + Central Dining',
  'v7-nessdan': 'v7 — Latest Baseline (ERV + Subpanel + North Sink)',
  'v8-ai-refined': 'v8 — v7 Perfected',
  'v9-ai-acoustic-loft': 'v9 — Beam-Aligned Acoustic & Daylight Sanctuary',
  'v10-ai-independent-suite': 'v10 — Independent 2-Bed Flex Apartment + Utility Bypass',
  'c1-clean-sunlit-hearth': 'c1 — Sunlit Culinary Great Room & Central Wet-Core',
  'c2-clean-west-sanctuary': 'c2 — South-Center Garden Master Wing & SE Window Office',
  'c3-clean-central-gallery': 'c3 — Walkout Culinary Conservatory & WIC-to-Laundry Spa Suite',
};

const DISPLAY_ORDER = [
  'c2-clean-west-sanctuary',
  'c1-clean-sunlit-hearth',
  'c3-clean-central-gallery',
  'v9-ai-acoustic-loft',
  'v10-ai-independent-suite',
  'v8-ai-refined',
  'v7-nessdan',
  'v6-nessdan',
  'v5-nessdan',
  'v5b-nessdan',
  'v4-nessdan',
  'v3-family',
  'v2-nessdan',
  'v1-nessdan',
  'v0-current-empty',
];

const ALLOWED_PUBLIC_AUTHORS = new Set(['existing', 'nessdan', 'family', 'ai', 'clean-v0']);
const ALLOWED_PUBLIC_ID_RX =
  /^(?:v0-current-empty|v[1-7]b?-(?:nessdan|family)|v(?:8|9|10)-ai-[a-z-]+|c[1-3]-clean-[a-z-]+)$/;

function resolveSourceDir() {
  const argIdx = process.argv.indexOf('--source');
  if (argIdx !== -1 && process.argv[argIdx + 1]) {
    return path.resolve(process.argv[argIdx + 1]);
  }
  if (process.env.FLOORPLAN_SOURCE_DIR) {
    return path.resolve(process.env.FLOORPLAN_SOURCE_DIR);
  }
  throw new Error(
    'Missing source data directory. Pass --source <dir> or set FLOORPLAN_SOURCE_DIR=<dir>.',
  );
}

function loadExtraRedactRules() {
  const raw = process.env.FLOORPLAN_REDACT_MAP;
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error('FLOORPLAN_REDACT_MAP must be a JSON array of [pattern, replacement] pairs.');
  }
  return parsed.map(([pattern, replacement, flags = 'gi']) => [new RegExp(pattern, flags), replacement]);
}

function loadExtraBlocklist() {
  const raw = process.env.PRIVACY_BLOCKLIST;
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((term) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
}

function normalizePublicPlanId(rawId) {
  if (rawId === 'v0-current-empty') return 'v0-current-empty';
  const match = rawId.match(/^(v[1-7]b?)-/);
  if (match) {
    const prefix = match[1];
    return prefix === 'v3' ? 'v3-family' : `${prefix}-nessdan`;
  }
  return rawId;
}

function derivePublicAuthor(publicId) {
  if (publicId === 'v0-current-empty') return 'existing';
  if (publicId.startsWith('c')) return 'clean-v0';
  if (/^v(?:8|9|10)-/.test(publicId)) return 'ai';
  if (publicId === 'v3-family') return 'family';
  return 'nessdan';
}

function scrubText(input, extraRedactRules) {
  if (typeof input !== 'string') return input;
  let s = input;

  // Apply optional caller-supplied local redaction rules first
  for (const [rx, replacement] of extraRedactRules) {
    s = s.replace(rx, replacement);
  }

  // Strip parenthetical references to site photos, raw CAD files, or field-note text files
  s = s.replace(/\s*\([^)]*(?:\.(?:jpg|jpeg|png|webp|dxf|txt)\b|floorplan-v|2026\d{4})[^)]*\)/gi, '');

  // Strip inline clauses referencing local image/CAD/text filenames
  s = s.replace(
    /\b(?:Clearly\s+)?visible\s+(?:through\s+doorway\s+)?in\s+[\w-]+\.(?:jpg|jpeg|png)\b(?:\s*(?:&|and|,)\s*[\w-]+\.(?:jpg|jpeg|png)\b)*\.?/gi,
    '',
  );
  s = s.replace(
    /\bSpiral\s+black\/yellow\s+safety\s+tape\s+visible\s+in\s+[\w.-]+(?:\s*(?:&|and)\s*[\w.-]+)*\.?/gi,
    'Finished with high-visibility safety striping.',
  );
  s = s.replace(/\byet\s+visual\s+alignment\s+in\s+[\w-]+\.jpg\s+lands/gi, 'yet visual sightline alignment lands');
  s = s.replace(/;\s*omitted\s+from\s+[\w-]+\.txt!?/gi, '.');
  s = s.replace(/Parsed\s+(?:verbatim|directly)\s+from\s+Floorplanner\s+DXF\.?/gi, 'Imported from calibrated CAD floorplan geometry.');
  s = s.replace(/Parsed\s+(?:verbatim|directly)\s+from\s+[^\s;]+(?:\s*\([^)]*\))?/gi, 'Imported from calibrated CAD floorplan geometry');
  s = s.replace(/Matches\s+[\w-]+\.png\s+1:1\s+using\s+Floorplanner\s+DXF\s+geometry\.?/gi, 'Matched 1:1 from baseline CAD geometry.');
  s = s.replace(/Matches\s+[\w-]+\.png:\s*/gi, 'Baseline revision: ');
  s = s.replace(/Digitized\s+from\s+[\w-]+\.png\s+(explicit\s+dimensions|dimensions|callouts)/gi, 'Digitized from baseline layout $1');
  s = s.replace(/Floorplanner\s+DXF/gi, 'CAD floorplan');
  s = s.replace(/Floorplanner/gi, 'CAD layout');
  s = s.replace(/\bfloorplans\/[^\s,;)]+/gi, 'CAD baseline');
  s = s.replace(/\b[\w-]+\.(?:dxf|png|jpg|jpeg|txt)\b/gi, 'CAD baseline');
  s = s.replace(/\bDXF\b/g, 'CAD');

  // Generalize regional building/energy code references
  s = s.replace(/2015\s+[A-Z][a-z]+\s+Residential\s+Code\s*\/\s*MUEC/g, 'IRC / Residential Energy Code');
  s = s.replace(/2015\s+[A-Z][a-z]+\s+Residential\s+Code/g, 'IRC residential building code');
  s = s.replace(/2015\s+MUEC/g, 'residential energy code');

  // Clean whitespace and leftover punctuation artifacts (preserve numeric ".." ranges)
  s = s.replace(/\(\s*\)/g, '');
  s = s.replace(/\s+([,.;:!?])/g, '$1');
  s = s.replace(/\s{2,}/g, ' ');
  s = s.replace(/:\s*:/g, ':');
  s = s.replace(/\.\s+\./g, '.');
  return s.trim();
}

function deepScrub(value, extraRedactRules, keyName = '') {
  if (typeof value === 'string') {
    if (keyName === 'id' || keyName === 'planId') {
      let cleanId = value;
      for (const [rx, replacement] of extraRedactRules) {
        if (/^[a-z0-9_-]+$/i.test(replacement)) {
          cleanId = cleanId.replace(rx, replacement.toLowerCase());
        }
      }
      return cleanId;
    }
    return scrubText(value, extraRedactRules);
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepScrub(item, extraRedactRules));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const cleanKey = k.endsWith('UtilityBypass') ? 'utilityBypass' : k;
      out[cleanKey] = deepScrub(v, extraRedactRules, cleanKey);
    }
    return out;
  }
  return value;
}

function scrubShell(rawShell, extraRedactRules) {
  const { photoPins: _p, laserChecklist: _l, ...rest } = rawShell;
  return deepScrub(rest, extraRedactRules);
}

function scrubPlan(rawPlan, extraRedactRules) {
  const { referenceScreenshot: _rs, sourceDxf: _sd, ...rest } = rawPlan;
  const publicId = normalizePublicPlanId(rawPlan.id);
  const scrubbed = deepScrub(rest, extraRedactRules);
  scrubbed.id = publicId;
  scrubbed.name = PUBLIC_PLAN_NAMES[publicId] ?? scrubbed.name;
  scrubbed.author = derivePublicAuthor(publicId);
  if (Array.isArray(scrubbed.designNotes)) {
    scrubbed.designNotes = scrubbed.designNotes.filter((n) => typeof n === 'string' && n.length > 0);
  }
  return scrubbed;
}

function scrubCritiques(rawLeaderboard, extraRedactRules) {
  const byId = {};
  for (const entry of rawLeaderboard.plans ?? []) {
    const publicId = normalizePublicPlanId(entry.planId);
    byId[publicId] = {
      planId: publicId,
      overallScore: entry.overallScore,
      grade: entry.grade,
      categoryScores: entry.categoryScores,
      flooringBreakdownSqFt: entry.flooringBreakdownSqFt,
      shines: (entry.shines ?? []).map((s) => scrubText(s, extraRedactRules)),
      lacks: (entry.lacks ?? []).map((s) => scrubText(s, extraRedactRules)),
      metrics: deepScrub(entry.metrics, extraRedactRules),
    };
  }
  return byId;
}

function assertPrivacyClean(label, content, extraBlocklist) {
  const genericForbidden = [
    /\.(?:jpg|jpeg|png|dxf|txt)\b/i,
    /[A-Z]:\\Users\\/i,
    /\/Users\/[^\s/]+/i,
    /\b\d{3,5}\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?:St|Rd|Ave|Dr|Ln|Blvd|Ct|Way|Pl|Twp)\b/,
    /20261207|20260603|20260616|20260328/i,
    ...extraBlocklist,
  ];
  const hits = [];
  for (const rx of genericForbidden) {
    const m = content.match(rx);
    if (m) {
      hits.push(`${rx} -> "${m[0]}"`);
    }
  }
  if (hits.length > 0) {
    throw new Error(`Privacy audit FAILED for ${label}: ${hits.join(', ')}`);
  }
}

function writeTsModule(filePath, header, body, extraBlocklist) {
  const content = `${header}\n${body}\n`;
  assertPrivacyClean(path.basename(filePath), content, extraBlocklist);
  fs.writeFileSync(filePath, content, 'utf8');
}

function main() {
  const sourceDir = resolveSourceDir();
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Source data directory not found: ${sourceDir}`);
  }
  const extraRedactRules = loadExtraRedactRules();
  const extraBlocklist = loadExtraBlocklist();
  fs.mkdirSync(OUT_DATA_DIR, { recursive: true });

  // 1. Shell
  const rawShell = JSON.parse(fs.readFileSync(path.join(sourceDir, 'shell.json'), 'utf8'));
  const shell = scrubShell(rawShell, extraRedactRules);
  writeTsModule(
    path.join(OUT_DATA_DIR, 'shellData.ts'),
    `// Auto-generated by scripts/sync-plans.mjs — privacy-scrubbed architectural shell.\nimport type { BasementShell } from '../types';`,
    `export const SHELL_DATA: BasementShell = ${JSON.stringify(shell, null, 2)};`,
    extraBlocklist,
  );

  // 2. All 15 Plans
  const plansDir = path.join(sourceDir, 'plans');
  const planFiles = fs
    .readdirSync(plansDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const plans = planFiles.map((file) => {
    const raw = JSON.parse(fs.readFileSync(path.join(plansDir, file), 'utf8'));
    return scrubPlan(raw, extraRedactRules);
  });

  for (const plan of plans) {
    if (!ALLOWED_PUBLIC_ID_RX.test(plan.id)) {
      throw new Error(`Disallowed public plan ID: ${plan.id}`);
    }
    if (!ALLOWED_PUBLIC_AUTHORS.has(plan.author)) {
      throw new Error(`Disallowed public author "${plan.author}" on plan ${plan.id}`);
    }
  }

  plans.sort((a, b) => {
    const ia = DISPLAY_ORDER.indexOf(a.id);
    const ib = DISPLAY_ORDER.indexOf(b.id);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return (a.versionOrder ?? 999) - (b.versionOrder ?? 999);
  });

  writeTsModule(
    path.join(OUT_DATA_DIR, 'plansData.ts'),
    `// Auto-generated by scripts/sync-plans.mjs — 15 privacy-scrubbed floorplan layouts.\nimport type { FloorPlan } from '../types';`,
    `export const BUILT_IN_PLANS: FloorPlan[] = ${JSON.stringify(plans, null, 2)};`,
    extraBlocklist,
  );

  // 3. Critiques
  const rawLeaderboard = JSON.parse(
    fs.readFileSync(path.join(sourceDir, 'critiques', 'leaderboard.json'), 'utf8'),
  );
  const critiquesById = scrubCritiques(rawLeaderboard, extraRedactRules);
  writeTsModule(
    path.join(OUT_DATA_DIR, 'critiquesData.ts'),
    `// Auto-generated by scripts/sync-plans.mjs — impartial 10-category spatial critiques.\nimport type { PlanCritiqueSummary } from '../types';`,
    `export const CRITIQUES_BY_ID: Record<string, PlanCritiqueSummary> = ${JSON.stringify(critiquesById, null, 2)};`,
    extraBlocklist,
  );

  console.log(
    `Synced 1 shell, ${plans.length} floorplans, and ${Object.keys(critiquesById).length} critiques into src/data/ (privacy audit passed).`,
  );
}

main();
