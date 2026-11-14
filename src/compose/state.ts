import { CONFIG } from '../config.js';
import type { Candidate, Ring } from '../types.js';
import type { ComposeState } from './types.js';
import { closedRing, ringArea, ringBounds } from '../geometry/local.js';

// Compose panel. Alt+right click opens it: the footprints grouped by base, what to merge,
// what to leave out, and what happens to a building already mapped there. The plan is
// computed from data only. The map overlay, the summary and the edit all read that plan.

/** The look of each state of a footprint, shared by the map overlay and the panel. */
export const STATE_COLORS = { in: '#4da3ff', own: '#2fd3a0', out: '#8e98a6' };

export const compose: ComposeState = {
  open: false,
  loc: null,
  click: null,
  items: [],
  primaryKey: null,
  promoted: new Set(),
  split: new Set(),
  cut: new Set(),
  bases: [],
  mode: new Map(),
  include: new Set(),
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
  plan: null,
  focus: null,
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
