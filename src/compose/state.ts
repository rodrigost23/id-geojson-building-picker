import { CONFIG } from '../config.js';
import type { Candidate, Ring } from '../types.js';
import type { ComposeState } from './types.js';
import { closedRing, ringArea, ringBounds } from '../geometry/local.js';

// Compose panel. Alt+right click opens it: the footprints grouped by base, what to merge,
// what to leave out, and what happens to a building already mapped there. The plan is
// computed from data only. The map overlay, the summary and the edit all read that plan.

/**
 * The color is the building, on the map and in the panel: blue is the main building, green the first one split off,
 * then pink and yellow. Grey is not mapped and red is cut out of the outline.
 */
export const BUILDING_COLORS: Record<string, string> = { '0': '#8e98a6', '1': '#4da3ff', '2': '#2fd3a0', '3': '#ff9fd0', '4': '#e6d34f', cut: '#ff453a' };

/** The color of a building by its number. The fifth and later buildings take the color of the fourth. */
export function buildingColor(number: number | 'cut'): string {
  return number === 'cut' ? BUILDING_COLORS.cut : BUILDING_COLORS[String(Math.min(number, 4))];
}

/** The short name of a building by its number, for the footer and the label on the map. */
export function buildingName(number: number, short = false): string {
  if (number === 1) return short ? 'Main' : 'Main building';
  if (number === 2) return short ? 'Split' : 'Split off';
  return short ? 'Split 2' : 'Another split';
}

/** Kept for the code that names the three colors of a footprint: in the building, split off, left out. */
export const STATE_COLORS = { in: BUILDING_COLORS['1'], own: BUILDING_COLORS['2'], out: BUILDING_COLORS['0'] };

export const compose: ComposeState = {
  open: false,
  loc: null,
  click: null,
  items: [],
  primaryKey: null,
  split: new Set(),
  cut: new Set(),
  bases: [],
  parent: new Map(),
  mode: new Map(),
  include: new Set(),
  touched: new Set(),
  keepHoles: true,
  flat: false,
  tags: true,
  unionBases: true,
  unionHeight: null,
  groups: [],
  groupOn: new Map(),
  groupHeight: new Map(),
  existingAction: null,
  removeParts: false,
  fields: { ...CONFIG.addressFields },
  addressChoice: new Map(),
  plan: null,
  focus: null,
  apply: null,
  applyHover: false,
  panel: null,
  svg: null,
  frame: 0,
  checked: false,
};

/** A footprint that exists only in the plan, such as a merged body or a merged roof piece. */
export function virtualItem(key: string, ring: Ring, height: number, code: string): Candidate {
  const closed = closedRing(ring);
  return {
    key,
    ring: closed,
    props: { [CONFIG.heightProperty]: height, [CONFIG.typeProperty]: code },
    bounds: ringBounds(closed),
    area: ringArea(closed),
    code,
    distance: 0,
    virtual: true,
  };
}
