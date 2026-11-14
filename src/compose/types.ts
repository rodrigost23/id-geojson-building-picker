import type { Candidate, OsmEntity, Point, Ring, Tags } from '../types.js';

/** A cadastre address record joined to a footprint. */
export interface AddressRecord {
  street?: string;
  number?: string;
  suburb?: string;
  postcode?: string;
  levels?: number | string;
  name?: string;
}

/** Which address fields the user lets the script fill. */
export type AddressFields = Record<string, boolean>;

/** A base footprint and the footprints standing on it. */
export interface BaseEntry {
  item: Candidate;
  promoted: boolean;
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
  main: boolean;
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
  ignored: Candidate[];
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
  promoted: Set<string>;
  split: Set<string>;
  /** Parts left out of the building whose footprint is also cut from the outline of their base. */
  cut: Set<string>;
  bases: BaseEntry[];
  mode: Map<string, string>;
  include: Set<string>;
  flat: boolean;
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
  plan: Plan | null;
  focus: string | null;
  panel: HTMLElement | null;
  svg: SVGSVGElement | null;
  frame: number;
  checked: boolean;
}
