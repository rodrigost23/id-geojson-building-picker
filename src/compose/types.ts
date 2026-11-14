import type { FieldCheck } from '../osm/nearby.js';
import type { Candidate, OsmEntity, Point, Ring, Tags } from '../types.js';

/** A cadastre address record joined to a footprint. */
export interface AddressRecord {
  street?: string;
  number?: string;
  suburb?: string;
  postcode?: string;
  levels?: number | string;
  name?: string;
  /** Set when the map writes the city or the state another way than the configuration does. */
  city?: string;
  state?: string;
}

/** Which address fields the user lets the script fill. */
export type AddressFields = Record<string, boolean>;

/** A base footprint, or a part that became a building, and the footprints standing on it at any depth. */
export interface BaseEntry {
  item: Candidate;
  parts: Candidate[];
}

/** Bases that become one building. */
export interface PlanEntry {
  bases: BaseEntry[];
  main: boolean;
}

/** Roof pieces of different bases that touch and can merge into one. */
export interface RoofGroup {
  id: string;
  keys: string[];
  heights: number[];
  ring: Ring;
  members: Candidate[];
}

export interface GroupInfo {
  enabled: boolean;
  reason: string;
  heights: number[];
  count: number;
  on: boolean;
  height?: number;
}

export interface UnionHeight {
  options: number[];
  value: number;
}

export interface UnionInfo {
  shown: boolean;
  feasible: boolean;
  height: UnionHeight | null;
  holes: number[];
}

export interface PartPlan {
  item: Candidate;
  role: 'base' | 'upper' | 'ground';
  tags: Tags;
  ring: Ring;
}

export interface ExistingOption {
  value: string;
  label: string;
  enabled: boolean;
  reason: string;
}

/** What is already mapped where the building goes, and what to do about it. */
export interface ExistingPlan {
  kind: string;
  way: OsmEntity;
  relation: OsmEntity | null;
  ring: Ring;
  olds: OsmEntity[];
  action: string | null;
  removeParts: boolean;
  inside: boolean;
}

export interface BuildingPlan {
  address: AddressRecord | null;
  /** How each address field compares with what is on the map near the building. */
  addressChecks: FieldCheck[];
  main: boolean;
  /** One for the main building, then two and up for the buildings split off from parts. It picks the color. */
  number: number;
  flat: boolean;
  outline: { ring: Ring; holes: Ring[]; tags: Tags };
  ground: PartPlan | null;
  parts: PartPlan[];
  top: number;
  existing: ExistingPlan | null;
  options: ExistingOption[];
  blocked: boolean;
  bases: Candidate[];
}

export interface Plan {
  buildings: BuildingPlan[];
  /** Footprints that are not mapped. */
  ignored: Candidate[];
  /** Parts that are not mapped and are also cut out of the outline they stood in. */
  cut: Candidate[];
  /** The building number of every footprint that is mapped, by key. */
  owner: Map<string, number>;
  notes: string[];
  ok: boolean;
  unionInfo: UnionInfo | null;
  groupInfo: Map<string, GroupInfo>;
}

/** The compose panel state. The plan is computed from it and never stored back into it. */
export interface ComposeState {
  open: boolean;
  loc: Point | null;
  click: { x: number; y: number } | null;
  items: Candidate[];
  primaryKey: string | null;
  /** Parts that were turned into a building of their own. */
  split: Set<string>;
  /** Parts left out of the building whose footprint is also cut from the outline they stood in. */
  cut: Set<string>;
  bases: BaseEntry[];
  /** What each part stands on, by key: another part, or its base. Bases have no entry. */
  parent: Map<string, string>;
  /** A base is in the building or out of it: the value is in or ignore. */
  mode: Map<string, string>;
  /** Parts mapped as parts of their building. A part the user never chose follows the footprint it stands on. */
  include: Set<string>;
  /** Parts the user chose for, so they no longer follow the footprint they stand on. */
  touched: Set<string>;
  flat: boolean;
  /** Whether the outline keeps the hole that bases closing in a courtyard leave. */
  keepHoles: boolean;
  /** Whether address, name and levels are written. Off leaves only the geometry and the source tags. */
  tags: boolean;
  unionBases: boolean;
  unionHeight: number | null;
  groups: RoofGroup[];
  groupOn: Map<string, boolean>;
  groupHeight: Map<string, number>;
  existingAction: string | null;
  removeParts: boolean;
  fields: AddressFields;
  /** Address values the user picked among the ones on the map, by field. A field with none is settled by the map. */
  addressChoice: Map<string, string>;
  plan: Plan | null;
  focus: string | null;
  /** The round apply button drawn on the map, by the position of its centre on the screen, or null when none is drawn. */
  apply: { x: number; y: number; radius: number } | null;
  /** Whether the cursor is over that button. */
  applyHover: boolean;
  panel: HTMLElement | null;
  svg: SVGSVGElement | null;
  frame: number;
  checked: boolean;
}
