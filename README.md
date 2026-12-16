# Spatial Floorplan XR — Quest 3 AR/VR & 3D Walkthrough Studio

Walk full-scale **1:1 architectural floorplans** directly inside your real room using **Meta Quest 3 Mixed Reality (WebXR Passthrough)**, explore them in **immersive VR** from anywhere, or tour them on desktop/mobile at an exact **5'8" eye-level** perspective.

Live deployment: **[https://nessdan.github.io/quest-floorplan-viewer/](https://nessdan.github.io/quest-floorplan-viewer/)**

---

## Highlights

- **15 Preloaded True-Scale Floorplans (`c1–c3`, `v8–v10`, `v1–v7`, `v0`)**: Opens straight into the #1 top-scored design with zero setup wall, complete with impartial 10-category spatial critic verdicts and instant **`A↔B` hot-swap comparison** (`Tab` / Quest `X`) from the exact spot you are standing.
- **Meta Quest 3 Mixed Reality (`immersive-ar`)**:
  - **2-Point Physical Landmark Calibration**: Point your right Quest controller at two physical floor landmarks (default: *Bottom of Stairs NW Corner* and *Fireplace Hearth Center*) to lock true millimeter `1:1` scale and exact heading—saved locally in `localStorage` and preserved across every plan switch.
  - **Hide Real Exterior Walls in AR** (default ON): Keeps your real windows, walkout glass, and fireplace visible in passthrough while overlaying virtual interior partitions, cabinetry, and furniture.
  - **Opt-In Quest 3 Depth Occlusion** & live opacity slider.
  - **Floating 3D In-Headset Spatial Menu** (`Y` button): Switch plans, flip `A↔B`, change visualization styles, toggle exterior walls/occlusion, or jump rooms without taking off the headset.
- **Immersive VR (`immersive-vr`)**: Smooth collision-aware thumbstick walking, 30° comfort snap-turn, parabolic floor teleport arc, and one-click room presets.
- **4 Live Architectural Visualization Modes**:
  1. **Full 3D (`1`)** — Full-height walls, procedural PBR materials (berber carpet, wide-plank oak laminate, limestone tile, epoxy slab, stacked stone, quartz, brushed stainless), recessed lighting, and GenieClip ceiling.
  2. **42" Cutaway (`2`)** — Waist-high architectural dollhouse cut walls with dark cut-caps for effortless spatial overview.
  3. **AR Blueprint (`3`)** — Glowing floor-tape footprints, door swing arcs, floating room area labels, and subtle translucent wall silhouettes.
  4. **X-Ray Beams (`4`)** — Translucent partitions highlighting structural steel Lally columns (encased vs. exposed), overhead steel I-beams, twin HVAC trunks, `6'-6"` walk-under ERV clearance, and NEC `36"×30"` breaker clearances.
- **Desktop & Mobile 5'8" Walkthrough + Interactive 2D Minimap Radar**:
  - Smooth damped **Orbit Dollhouse** + pointer-locked **5'8" FPS Walk** with doorway-carved wall collision, automatic safe-spot snapping on plan switches, and real-time room & ceiling headroom telemetry.
  - Click anywhere on the live **2D Minimap Radar** to teleport directly to that spot.
- **Custom Upload Studio (Studio `.json` & 2D Floorplan Images)**:
  - Drop any calibrated Studio `FloorPlan` `.json` to load a full 3D model instantly.
  - Or drop any 2D floorplan image (`PNG`, `JPG`, `WebP`, `SVG`) to tap an origin datum corner, knock out background color with GPU smoothstep chroma-keying, set real-world width in meters, and optionally extrude 3D PBR walls & fixtures.

---

## Meta Quest 3 Quick Start

1. Open **[https://nessdan.github.io/quest-floorplan-viewer/](https://nessdan.github.io/quest-floorplan-viewer/)** in **Meta Quest Browser** (WebXR requires HTTPS).
2. Tap **Enter AR** (in your physical space) or **Enter VR** (from anywhere).
3. In **AR (2-Point Calibration)**:
   - Aim the floor reticle at **Landmark A** (default: *Bottom of Stairs NW Corner*) and squeeze **Right Trigger**.
   - Aim at **Landmark B** (default: *Fireplace Hearth Center*) and squeeze **Right Trigger** to lock position and heading.
   - Press **`A`** to lock the anchor, then press **`X`** to flip between designs while standing in place!

### Quest Controller Controls

| Input | Mixed Reality (`immersive-ar`) | Immersive VR (`immersive-vr`) |
| --- | --- | --- |
| **Right Trigger** | Click Spatial Menu / place Calibration Point A → B | Click Spatial Menu / parabolic floor teleport |
| **Left `Y` Button** | Toggle 3D Floating Spatial Menu | Toggle 3D Floating Spatial Menu |
| **Left `X` Button** | Instant `A↔B` Plan Flip / Next Featured Design | Instant `A↔B` Plan Flip / Next Featured Design |
| **Right `B` Button** | Cycle View Mode (`Full` → `Cutaway` → `Blueprint` → `X-Ray`) | Cycle View Mode |
| **Right `A` Button** | Lock / Unlock Floor Anchor | — |
| **Left Thumbstick** | Adjust AR Opacity (Up/Down) | Smooth Collision-Aware Walking |
| **Right Thumbstick** | Fine Nudge / Rotate (when unlocked) | 30° Comfort Snap-Turn (Left/Right) |

### Desktop Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `V` | Toggle **Orbit Dollhouse** ↔ **5'8" FPS Walk** |
| `W` `A` `S` `D` / Arrows | Walk (hold `Shift` for brisk pace, `C` to crouch) |
| `Tab` | Instant **`A↔B` Plan Flip** (keeps exact standing position) |
| `[` / `]` | Previous / Next Plan |
| `1` `2` `3` `4` | Full 3D · 42" Cutaway · Blueprint · X-Ray |
| `M` | Toggle 2D Minimap Radar |
| `\` | Focus Mode (hide all UI overlays) |

---

## Local Development

```bash
npm install
npm run dev          # http://localhost:5173 (exposed on LAN via --host)
npm run typecheck    # Strict TypeScript check
npm test             # Run unit tests
npm run build        # Build static GitHub Pages bundle into docs/
```

---

## Privacy

All bundled floorplan layouts are privacy-scrubbed architectural geometry only—zero street addresses, personal identifying details, or site photographs are stored in this public repository.

Built by **NessDan**.
