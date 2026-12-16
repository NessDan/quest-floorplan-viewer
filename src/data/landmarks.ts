import type { CalibrationLandmark, LandmarkId } from '../types';

/**
 * Exact physical floor-touching landmarks in canonical basement inch coordinates
 * (Origin (0, 0) at NW bounding-box corner; +X East, +Y South).
 * Derived directly from shell.json perimeter walls, central stairs, hearth, and columns.
 */
export const LANDMARKS: readonly CalibrationLandmark[] = [
  {
    id: 'stairs_nw',
    label: 'Bottom of Stairs (NW Corner)',
    shortLabel: 'Stairs NW',
    xIn: 277.8,
    yIn: 199.87,
    description: 'West corner where the lowest basement stair riser meets the slab.',
  },
  {
    id: 'stairs_ne',
    label: 'Bottom of Stairs (NE Corner)',
    shortLabel: 'Stairs NE',
    xIn: 330.8,
    yIn: 199.87,
    description: 'East corner where the lowest basement stair riser meets the slab.',
  },
  {
    id: 'fireplace_center',
    label: 'Fireplace Hearth Center',
    shortLabel: 'Fireplace',
    xIn: 58.9,
    yIn: 369.6,
    description: 'Front-center floor line of the stacked-stone fireplace hearth on the West wall.',
  },
  {
    id: 'walkout_door',
    label: 'Walkout Sliding Door Center',
    shortLabel: 'Walkout Door',
    xIn: 5.91,
    yIn: 557.81,
    description: 'Center floor threshold of the 6-ft West walkout sliding glass door.',
  },
  {
    id: 'sw_corner',
    label: 'SW Walkout Floor Corner',
    shortLabel: 'SW Corner',
    xIn: 5.91,
    yIn: 649.91,
    description: 'Inner SW corner where the West walkout drywall meets the South frost-wall baseboard.',
  },
  {
    id: 'nw_mech_corner',
    label: 'NW Mechanical Corner',
    shortLabel: 'NW Corner',
    xIn: 47.91,
    yIn: 5.91,
    description: 'Inner NW corner where the Upper West wall meets the North furnace wall.',
  },
  {
    id: 'pole_furnace',
    label: 'Furnace Steel Column Base',
    shortLabel: 'Furnace Pole',
    xIn: 223.9,
    yIn: 173.9,
    description: 'Floor base center of the North steel Lally column along the primary N-S beam.',
  },
  {
    id: 'pole_fireplace',
    label: 'Fireplace Steel Column Base',
    shortLabel: 'Fireplace Pole',
    xIn: 223.9,
    yIn: 338.9,
    description: 'Floor base center of the central steel Lally column opposite the fireplace.',
  },
];

export const LANDMARKS_BY_ID: Readonly<Record<LandmarkId, CalibrationLandmark>> = LANDMARKS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<LandmarkId, CalibrationLandmark>,
);
