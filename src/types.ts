import type * as THREE from 'three';

export interface DxfTransform {
  originDxfCm: [number, number];
  cmPerInch: number;
  flipY: boolean;
}

export interface ShellBounds {
  width: number;
  height: number;
  slabToJoistHeight: number;
  genieClipDrop: number;
}

export interface PerimeterWall {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
  label?: string;
  hasFrostLedge?: boolean;
  ledgeHeight?: number;
  ledgeDepth?: number;
  notes?: string;
}

export interface ExteriorOpening {
  id: string;
  wallId?: string;
  kind: 'window' | 'sliding_door' | string;
  x: number;
  y: number;
  width: number;
  height: number;
  sillHeight?: number;
  rotationDeg: number;
  isEgressCandidate?: boolean;
  label?: string;
  notes?: string;
}

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UnderStairDoor {
  x: number;
  y: number;
  width: number;
  height?: number;
  face: 'south' | 'north' | 'east' | 'west' | string;
  notes?: string;
}

export interface StairsSpec {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  direction: 'descends_south_to_north' | string;
  northLandingBox?: RectBox;
  existingUnderStairDoor?: UnderStairDoor;
  notes?: string;
}

export interface FireplaceSpec {
  id?: string;
  x: number;
  y: number;
  width: number;
  depth: number;
  height?: number;
  rotationDeg?: number;
  notes?: string;
}

export interface StructuralPole {
  id: string;
  name: string;
  x: number;
  y: number;
  diameter: number;
  uncertaintyInches?: number;
  notes?: string;
}

export interface CeilingObstruction {
  id: string;
  kind: 'steel_ibeam' | 'hvac_trunk' | 'header_beam' | string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  dropBelowJoists: number;
  bottomHeightFromSlab: number;
  label?: string;
  notes?: string;
}

export interface MepEquipmentBox {
  id?: string;
  label?: string;
  x: number;
  y: number;
  width?: number;
  depth?: number;
  diameter?: number;
  height?: number;
  rotationDeg?: number;
  notes?: string;
}

export interface MepErv extends MepEquipmentBox {
  width: number;
  depth: number;
  zBottom: number;
  zTop: number;
  walkUnderClear?: boolean;
}

export interface MepMainPanel extends MepEquipmentBox {
  amperage?: number;
  model?: string;
  necClearanceBox?: RectBox;
  clearanceDepth?: number;
  clearanceWidth?: number;
}

export interface CandidateSubpanel extends MepEquipmentBox {
  id: string;
  name?: string;
  recommended?: boolean;
  feederLengthFt?: number;
}

export interface RoughInMarker {
  id: string;
  kind?: string;
  label?: string;
  x: number;
  y: number;
  diameter?: number;
  notes?: string;
}

export interface BasementMep {
  furnace: MepEquipmentBox;
  waterHeater: MepEquipmentBox;
  erv: MepErv;
  mainPanel: MepMainPanel;
  sumpPump: MepEquipmentBox;
  waterMeterShutoff: MepEquipmentBox;
  candidateSubpanels: CandidateSubpanel[];
  existingRoughIns: RoughInMarker[];
}

export interface BasementShell {
  units: string;
  dxfTransform?: DxfTransform;
  bounds: ShellBounds;
  perimeterWalls: PerimeterWall[];
  exteriorOpenings: ExteriorOpening[];
  stairs: StairsSpec;
  fireplace?: FireplaceSpec;
  structuralPoles: StructuralPole[];
  ceilingObstructions: CeilingObstruction[];
  mep: BasementMep;
  photoPins?: unknown[];
  laserChecklist?: unknown[];
}

export interface WallSegment {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
  height?: number;
  isAcousticInsulated?: boolean;
  hidesBeamId?: string;
  notes?: string;
}

export type OpeningKind =
  | 'door'
  | 'double_door'
  | 'pocket_door'
  | 'bifold'
  | 'cased_opening'
  | string;

export interface Opening {
  id: string;
  kind: OpeningKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
  swing?: 'left' | 'right' | 'both' | 'none' | string;
  isSolidCoreAcoustic?: boolean;
  notes?: string;
}

export type FlooringMaterial = 'carpet' | 'laminate' | 'tile' | 'concrete';

export type RoomCategory =
  | 'living'
  | 'kitchen'
  | 'dining'
  | 'bedroom'
  | 'bathroom'
  | 'powder'
  | 'office'
  | 'laundry'
  | 'closet'
  | 'mechanical'
  | 'storage'
  | 'utility'
  | 'entry'
  | 'flex'
  | string;

export interface RoomZone {
  id: string;
  name: string;
  category: RoomCategory;
  polygon: [number, number][];
  labelPos: [number, number];
  flooring: FlooringMaterial;
  areaSqFt: number;
  notes?: string;
}

export interface Fixture {
  id: string;
  kind: string;
  label?: string;
  x: number;
  y: number;
  width: number;
  depth: number;
  height: number;
  elevationZ?: number;
  rotationDeg: number;
  notes?: string;
}

export interface FloorPlan {
  id: string;
  name: string;
  author: 'existing' | 'nessdan' | 'family' | 'ai' | 'clean-v0' | 'custom' | string;
  versionOrder: number;
  sourceType: string;
  summary: string;
  designNotes: string | string[];
  walls: WallSegment[];
  openings: Opening[];
  rooms: RoomZone[];
  fixtures: Fixture[];
}

export type ViewStyleMode = 'full' | 'cutaway' | 'blueprint' | 'xray';

export type PlanGroupId = 'featured' | 'clean-v0' | 'ai' | 'family' | 'shell' | 'custom';

export type LandmarkId =
  | 'stairs_nw'
  | 'stairs_ne'
  | 'fireplace_center'
  | 'walkout_door'
  | 'sw_corner'
  | 'nw_mech_corner'
  | 'pole_furnace'
  | 'pole_fireplace';

export interface CalibrationLandmark {
  id: LandmarkId;
  label: string;
  shortLabel: string;
  xIn: number;
  yIn: number;
  whereInRoom: string;
  exactSpot: string;
  description: string;
}

export interface CalibrationPairPreset {
  id: string;
  label: string;
  shortLabel: string;
  badge: string;
  landmarkA: LandmarkId;
  landmarkB: LandmarkId;
  summary: string;
}

export interface CalibrationPose {
  position: [number, number, number];
  rotationY: number;
  scale: number;
  errorMeters: number;
}

export interface SavedCalibrationState {
  mode: 'two-point' | 'one-point';
  landmarkA: LandmarkId;
  landmarkB: LandmarkId;
  pose: CalibrationPose | null;
  locked: boolean;
  hideExteriorWallsInAr: boolean;
  opacity: number;
  depthOcclusion: boolean;
  wallHeightFt: number;
}

export interface CustomImagePlanSpec {
  id: string;
  name: string;
  imageUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  originU: number;
  originV: number;
  realWidthMeters: number;
  keyEnabled: boolean;
  keyColorRgb: [number, number, number];
  keyThreshold: number;
  extrudeWalls: boolean;
  wallHeightMeters: number;
  objectHeightMeters: number;
}

export interface FlooringBreakdownSqFt {
  carpet: number;
  laminate: number;
  tile: number;
  concrete: number;
  total?: number;
  [key: string]: number | undefined;
}

export interface PlanCritiqueSummary {
  planId: string;
  overallScore: number;
  grade: string;
  categoryScores: Record<string, number>;
  flooringBreakdownSqFt?: FlooringBreakdownSqFt;
  shines: string[];
  lacks: string[];
  metrics?: Record<string, unknown>;
}

export interface SceneBuildOptions {
  viewStyle: ViewStyleMode;
  hideExteriorWalls: boolean;
  opacity: number;
  showCeiling: boolean;
}

export interface BuiltPlanHandles {
  root: THREE.Group;
  setViewStyle: (mode: ViewStyleMode) => void;
  setHideExteriorWalls: (hide: boolean) => void;
  setOpacity: (alpha: number) => void;
  updateCeilingVisibility: (
    cameraWorldY: number,
    mode: 'orbit' | 'walk' | 'vr' | 'ar',
  ) => void;
  dispose: () => void;
}

export interface RoomTeleportPreset {
  id: string;
  label: string;
  xM: number;
  zM: number;
  yawRad: number;
}

export interface WalkTelemetry {
  roomName: string;
  category: string;
  flooring: FlooringMaterial | 'open';
  areaSqFt: number;
  ceilingHeightIn: number;
  ceilingLabel: string;
  xIn: number;
  yIn: number;
}

export interface XrCapabilityStatus {
  arSupported: boolean;
  vrSupported: boolean;
  activeMode: 'none' | 'ar' | 'vr';
  message: string;
}
