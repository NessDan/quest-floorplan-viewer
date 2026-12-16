import type { CalibrationLandmark, CalibrationPairPreset, LandmarkId } from '../types';

const INCH_TO_METERS = 0.0254;

/**
 * Exact physical floor-touching landmarks in canonical basement inch coordinates.
 * Plain-English labels and sighting cues avoid compass jargon so users can
 * identify each exact floor point effortlessly while wearing a headset.
 */
export const LANDMARKS: readonly CalibrationLandmark[] = [
  {
    id: 'fireplace_center',
    label: 'Stone Fireplace — Front Center on Floor',
    shortLabel: 'Fireplace Front',
    xIn: 58.9,
    yIn: 369.6,
    whereInRoom: 'Main open wall with the gray stacked-stone fireplace',
    exactSpot:
      'Floor right where the front face of the gray stone touches the concrete, centered directly below the black fireplace glass.',
    description:
      'Main open wall with the gray stacked-stone fireplace. Floor right where the front face of the gray stone touches the concrete, centered directly below the black fireplace glass.',
  },
  {
    id: 'walkout_door',
    label: 'Walkout Sliding Glass Door — Center of Track',
    shortLabel: 'Sliding Door Center',
    xIn: 5.91,
    yIn: 557.81,
    whereInRoom: '6-ft glass patio sliding door leading to the backyard',
    exactSpot:
      'Middle of the bottom door track on the floor, right at the center vertical frame where the two glass panels overlap.',
    description:
      '6-ft glass patio sliding door leading to the backyard. Middle of the bottom door track on the floor, right at the center vertical frame where the two glass panels overlap.',
  },
  {
    id: 'pole_fireplace',
    label: 'Middle Striped Steel Pole — Floor Base',
    shortLabel: 'Middle Steel Pole',
    xIn: 223.9,
    yIn: 338.9,
    whereInRoom: 'Round black-and-yellow striped steel post between the Fireplace and the Stairs',
    exactSpot:
      'Concrete floor right against the center base of the round striped steel post across from the fireplace.',
    description:
      'Round black-and-yellow striped steel post between the Fireplace and the Stairs. Concrete floor right against the center base of the round striped steel post across from the fireplace.',
  },
  {
    id: 'pole_furnace',
    label: 'Furnace-Side Striped Steel Pole — Floor Base',
    shortLabel: 'Furnace Steel Pole',
    xIn: 223.9,
    yIn: 173.9,
    whereInRoom:
      'Round black-and-yellow striped steel post in front of the Bottom of the Stairs (near the Furnace)',
    exactSpot:
      'Concrete floor right against the center base of the round striped steel post nearest the furnace.',
    description:
      'Round black-and-yellow striped steel post in front of the Bottom of the Stairs (near the Furnace). Concrete floor right against the center base of the round striped steel post nearest the furnace.',
  },
  {
    id: 'stairs_nw',
    label: 'Bottom Stair Step — Left Corner (Handrail Side)',
    shortLabel: 'Bottom Step (Rail)',
    xIn: 277.8,
    yIn: 199.87,
    whereInRoom: 'Very bottom step of the staircase, on your LEFT side as you walk downstairs',
    exactSpot:
      'Floor right where the lowest white vertical stair riser meets the concrete on the outer handrail edge (ignore the top step lip and the wood post set back on step 1).',
    description:
      'Very bottom step of the staircase, on your LEFT side as you walk downstairs. Floor right where the lowest white vertical stair riser meets the concrete on the outer handrail edge (ignore the top step lip and the wood post set back on step 1).',
  },
  {
    id: 'stairs_ne',
    label: 'Bottom Stair Step — Right Corner (Wall Side)',
    shortLabel: 'Bottom Step (Wall)',
    xIn: 330.8,
    yIn: 199.87,
    whereInRoom: 'Very bottom step of the staircase, on your RIGHT side as you walk downstairs',
    exactSpot:
      'Floor right where the lowest white vertical stair riser meets the concrete at the right-hand stairwell drywall corner.',
    description:
      'Very bottom step of the staircase, on your RIGHT side as you walk downstairs. Floor right where the lowest white vertical stair riser meets the concrete at the right-hand stairwell drywall corner.',
  },
  {
    id: 'sw_corner',
    label: 'Walkout 90° Corner (Sliding-Door Wall × Window Wall)',
    shortLabel: 'Walkout 90° Corner',
    xIn: 5.91,
    yIn: 649.91,
    whereInRoom: '90° room corner to the left of the Sliding Glass Door when facing outside',
    exactSpot:
      'Exact 90° floor corner where the Sliding-Door wall white baseboard meets the Window-wall low ledge baseboard.',
    description:
      '90° room corner to the left of the Sliding Glass Door when facing outside. Exact 90° floor corner where the Sliding-Door wall white baseboard meets the Window-wall low ledge baseboard.',
  },
  {
    id: 'nw_mech_corner',
    label: 'Furnace Room 90° Corner (Left of Furnace)',
    shortLabel: 'Furnace 90° Corner',
    xIn: 47.91,
    yIn: 5.91,
    whereInRoom:
      'Far 90° floor corner in the utility zone to the left of the furnace (when facing the furnace)',
    exactSpot:
      'Exact 90° floor corner where the two white baseboards meet past the elevated ERV.',
    description:
      'Far 90° floor corner in the utility zone to the left of the furnace (when facing the furnace). Exact 90° floor corner where the two white baseboards meet past the elevated ERV.',
  },
];

export const LANDMARKS_BY_ID: Readonly<Record<LandmarkId, CalibrationLandmark>> = LANDMARKS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<LandmarkId, CalibrationLandmark>,
);

export const CALIBRATION_PAIR_PRESETS: readonly CalibrationPairPreset[] = [
  {
    id: 'fireplace-walkout',
    label: 'Fireplace → Sliding Door',
    shortLabel: 'Fireplace → Door',
    badge: 'Recommended',
    landmarkA: 'fireplace_center',
    landmarkB: 'walkout_door',
    summary: `Permanent walls & glass door track (16'-4" apart) — no poles or stair guessing.`,
  },
  {
    id: 'fireplace-pole',
    label: 'Fireplace → Middle Pole',
    shortLabel: 'Fireplace → Pole',
    badge: 'Main Room',
    landmarkA: 'fireplace_center',
    landmarkB: 'pole_fireplace',
    summary: `Stand in the main room: click fireplace stone base, then turn to the middle striped pole (14'-0" apart).`,
  },
  {
    id: 'two-poles',
    label: 'Middle Pole → Furnace Pole',
    shortLabel: 'Two Steel Poles',
    badge: 'Fastest',
    landmarkA: 'pole_fireplace',
    landmarkB: 'pole_furnace',
    summary: `Click the floor base of the two round striped steel posts along the main beam (13'-9" apart).`,
  },
  {
    id: 'stairs-fireplace',
    label: 'Bottom Stair Step → Fireplace',
    shortLabel: 'Stairs → Fireplace',
    badge: 'From Stairs',
    landmarkA: 'stairs_nw',
    landmarkB: 'fireplace_center',
    summary: `Click bottom stair riser corner (handrail side) right as you come downstairs, then fireplace front (23'-1" apart).`,
  },
];

/**
 * Formats an inch measurement as nearest-whole-inch feet & inches (e.g. 167.83 -> 14'-0").
 */
export function formatInchesAsFeetInches(inches: number): string {
  const safeInches = Number.isFinite(inches) ? Math.max(0, inches) : 0;
  const totalRounded = Math.round(safeInches);
  const feet = Math.floor(totalRounded / 12);
  const remInches = totalRounded % 12;
  return `${feet}'-${remInches}"`;
}

/**
 * Returns the exact straight-line floor distance between two calibration landmarks.
 */
export function getLandmarkPairDistance(
  idA: LandmarkId,
  idB: LandmarkId,
): { inches: number; meters: number; feetInches: string } {
  const a = LANDMARKS_BY_ID[idA];
  const b = LANDMARKS_BY_ID[idB];
  const inches = a && b ? Math.hypot(b.xIn - a.xIn, b.yIn - a.yIn) : 0;
  return {
    inches,
    meters: inches * INCH_TO_METERS,
    feetInches: formatInchesAsFeetInches(inches),
  };
}
