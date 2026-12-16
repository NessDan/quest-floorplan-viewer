# Quest Floorplan Viewer — Project Guide (`AGENTS.md`)

True-scale WebXR Mixed Reality (AR), VR, and Desktop 5'8" Architectural Floorplan Studio built with Vite, TypeScript, and Three.js for Meta Quest 3 and modern browsers. Served publicly via GitHub Pages from `docs/` at `https://nessdan.github.io/quest-floorplan-viewer/`.

---

## Non-Negotiable Public Repo Privacy Rules

`NessDan/quest-floorplan-viewer` is a **PUBLIC** GitHub repository:

1. **Zero Personal / Location PII**: NEVER commit street addresses, house numbers, municipality or subdivision names, personal first/last names, family notes, private design journals, or raw site photography anywhere in `src/`, `scripts/`, `docs/`, `tests/`, `README.md`, or commit messages.
2. **Automated Sync Privacy Gate**: Sync floorplan data from an external CAD/Studio data directory via `FLOORPLAN_SOURCE_DIR=<path> npm run sync:plans` (`scripts/sync-plans.mjs`), which strips site photo pins, personal checklists, screenshots, and local CAD paths, neutralizes personal wording, and fails hard if any restricted token remains.
3. **Public Attribution**: Use the handle `NessDan` for public credits.

---

## Architecture

```text
quest-floorplan-viewer/
├── index.html                   # App shell HTML entry (Vite root)
├── package.json                 # Vite 6 + TypeScript 5.7 + Three.js 0.172
├── tsconfig.json                # Strict ES2022 + bundler moduleResolution
├── vite.config.ts               # base: './', builds static GitHub Pages bundle into docs/ + docs/.nojekyll
├── scripts/
│   └── sync-plans.mjs           # Privacy-scrubbing sync from external Studio data (FLOORPLAN_SOURCE_DIR) -> src/data/
├── src/
│   ├── types.ts                 # Shared canonical TypeScript interfaces (Shell, Plan, XR, Scene, UI)
│   ├── main.ts                  # WebGLRenderer, WebXR loop, keyboard shortcuts, app wiring
│   ├── data/
│   │   ├── index.ts             # Public exports, FEATURED_PLAN_IDS, classifyPlanGroup, parseUploadedFloorPlanJson
│   │   ├── landmarks.ts         # 8 calibrated physical basement floor landmarks (canonical inches)
│   │   ├── shellData.ts         # Auto-generated privacy-scrubbed physical shell
│   │   ├── plansData.ts         # Auto-generated 15 privacy-scrubbed floorplans (ranked c2 #1 first)
│   │   └── critiquesData.ts     # Auto-generated 10-category spatial critic summaries
│   ├── scene/                   # True 1:1 meter PBR 3D engine (materials, environment, architecturalBuilder, imagePlanBuilder, walkCollision)
│   ├── xr/                      # Meta Quest 3 WebXR AR/VR session manager, 2-point calibration, 3D floating menu, desktop 5'8" controls
│   ├── ui/                      # App shell HUD, interactive 2D minimap radar, custom JSON/image upload modal
│   └── styles/                  # Warm Obsidian Architectural Precision CSS
├── tests/
│   └── calibration_and_collision.test.mjs  # Fast Node test suite (data integrity, privacy, 2-pt calibration, collision)
└── docs/                        # Static production bundle built by `npm run build` for GitHub Pages
```

---

## Coordinate & Scale Contract

- **Canonical Plan Units**: Inches (`(0, 0)` at NW bounding corner; `+X` East `0..667.82"`, `+Y` South `0..661.82"`, `+Z` Up `0..108"` slab-to-joist, `105.5"` finished GenieClip ceiling).
- **3D & WebXR World Units**: True 1:1 meters (`1 in = 0.0254 m`).
  - `worldX = xIn * 0.0254` (East)
  - `worldY = zIn * 0.0254` (Up from slab; `WALKER_EYE_M = 68 * 0.0254 = 1.7272 m`)
  - `worldZ = yIn * 0.0254` (South)
- **Calibration Invariant**: Switching between any of the 15 built-in floorplans MUST preserve the locked/calibrated `CalibrationPose` verbatim so virtual rooms hot-swap seamlessly around the user on the physical floor.

---

## Commands

```bash
npm install          # Install dependencies
npm run dev          # Start Vite dev server (--host for LAN / Quest Browser testing)
npm run typecheck    # Strict TypeScript check (tsc --noEmit)
npm run build        # Typecheck + build static GitHub Pages bundle into docs/ (+ docs/.nojekyll)
npm run preview      # Preview built bundle locally
npm run sync:plans   # Re-sync privacy-scrubbed data (pass FLOORPLAN_SOURCE_DIR=<path>)
npm test             # Run fast Node unit tests (tests/*.test.mjs)
```

---

## Deployment (GitHub Pages)

GitHub Pages serves the `docs/` folder on `main`. Always run `npm run build` after source changes so `docs/` stays in sync before committing and pushing. `vite.config.ts` automatically writes `docs/.nojekyll` during `closeBundle`.
