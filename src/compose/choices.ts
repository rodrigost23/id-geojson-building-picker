import { compose } from './state.js';
import { CONFIG } from '../config.js';
import { shareInside } from '../data/candidates.js';
import { closedRing } from '../geometry/local.js';
import { ringDifference } from '../geometry/rings.js';
import type { Candidate, Ring } from '../types.js';

// The choices of the compose panel and what they mean, in one place for the plan, the panel and the map.
//
// A base is in the building or out of it. A part is in the building, left out, or left out and cut out of the
// outline it stood in. Splitting is not a state: it turns a part into a building of its own, and from then on the
// footprints that stand on it are parts of that building.

export type PartState = 'in' | 'out' | 'cut' | 'split';

const allParts = () => compose.bases.flatMap((entry) => entry.parts);

export function composeItemOf(key: string): Candidate | undefined {
  return compose.bases.find((entry) => entry.item.key === key)?.item || allParts().find((part) => part.key === key);
}

export function composeIsBase(key: string) {
  return compose.bases.some((entry) => entry.item.key === key);
}

/** The footprints that stand directly on a base or on a part, in the order of the list. */
export function composeChildren(key: string): Candidate[] {
  const base = compose.bases.find((entry) => entry.item.key === key);
  const pool = base ? base.parts : allParts();
  return pool.filter((part) => compose.parent.get(part.key) === key);
}

/** Whether a footprint stands somewhere above another, at any depth. */
export function composeDescends(key: string, ancestor: string) {
  let up = compose.parent.get(key);
  while (up) {
    if (up === ancestor) return true;
    up = compose.parent.get(up);
  }
  return false;
}

/** Whether a base is in the building, or a part is in it or is a building. This is what its own parts follow. */
export function composeActive(key: string): boolean {
  if (composeIsBase(key)) return compose.mode.get(key) === 'in';
  const state = composePartState(key);
  return state === 'in' || state === 'split';
}

/**
 * The state of a part. A part nobody chose for follows what it stands on: it is in the building when that is, and
 * when it is mapped by default. A part that was chosen for keeps its choice, so one of them can stand in for a base
 * that is left out.
 */
export function composePartState(key: string): PartState {
  const parent = compose.parent.get(key);
  const parentActive = parent ? composeActive(parent) : false;
  if (compose.split.has(key) && parentActive) return 'split';
  if (compose.touched.has(key)) {
    if (compose.include.has(key)) return 'in';
    return compose.cut.has(key) && parentActive ? 'cut' : 'out';
  }
  return compose.include.has(key) && parentActive ? 'in' : 'out';
}

/**
 * Takes out the combinations that mean nothing. A part cannot be split off, or cut out, of something that is
 * not in a building: it is then simply mapped, and it becomes the building.
 */
export function composeNormalize() {
  const depth = (key: string) => {
    let n = 0;
    let up = compose.parent.get(key);
    while (up) {
      n++;
      up = compose.parent.get(up);
    }
    return n;
  };
  allParts()
    .slice()
    .sort((a, b) => depth(a.key) - depth(b.key))
    .forEach((part) => {
      const parent = compose.parent.get(part.key);
      if (parent && composeActive(parent)) return;
      if (compose.split.has(part.key)) {
        compose.split.delete(part.key);
        compose.touched.add(part.key);
        compose.include.add(part.key);
      }
      compose.cut.delete(part.key);
    });
}

/** The base, or the part that was split off, whose building a footprint is in. */
export function composeBuildingRoot(key: string): string {
  let up = compose.parent.get(key);
  while (up) {
    if (composeIsBase(up) || compose.split.has(up)) return up;
    up = compose.parent.get(up);
  }
  return key;
}

/**
 * Whether a part can be split off or cut out. It must stand in a building, and touch the edge of that building, so
 * that what is left keeps one shape. Otherwise the building would have a hole where the part was.
 */
export function composeCanReshape(part: Candidate): boolean {
  const parent = compose.parent.get(part.key);
  if (!parent || !composeActive(parent) || compose.split.has(part.key)) return false;
  const root = composeItemOf(composeBuildingRoot(part.key));
  return Boolean(root && ringDifference(root.ring, part.ring));
}

/**
 * Whether a part covers nearly all of the footprint that starts its building. Splitting it off would leave only
 * slivers behind, so what it can do instead is become the building itself.
 */
export function composeFillsRoot(part: Candidate): boolean {
  const parent = compose.parent.get(part.key);
  if (!parent || !composeActive(parent) || compose.split.has(part.key)) return false;
  const rootKey = composeBuildingRoot(part.key);
  const root = composeItemOf(rootKey);
  return Boolean(root && composeIsBase(rootKey) && part.area / root.area >= CONFIG.fillShare && shareInside(part, root) >= 0.95);
}

/**
 * A part that fills its base becomes the building: the base is left out and the part is mapped in its place, with
 * what stands on it. The base can be taken back with its own icon.
 */
export function composeStandAlone(key: string) {
  const rootKey = composeBuildingRoot(key);
  if (!composeIsBase(rootKey)) return;
  compose.mode.set(rootKey, 'ignore');
  composeSetPart(key, 'in');
}

export function composeSetBase(key: string, on: boolean) {
  compose.mode.set(key, on ? 'in' : 'ignore');
  composeNormalize();
}

export function composeSetPart(key: string, state: 'in' | 'out' | 'cut') {
  compose.touched.add(key);
  compose.split.delete(key);
  if (state === 'in') {
    compose.include.add(key);
    compose.cut.delete(key);
  } else if (state === 'out') {
    compose.include.delete(key);
    compose.cut.delete(key);
  } else {
    compose.include.delete(key);
    compose.cut.add(key);
  }
  composeNormalize();
}

/** Turns a part into a building of its own. */
export function composeSplit(key: string) {
  compose.touched.add(key);
  compose.include.delete(key);
  compose.cut.delete(key);
  compose.split.add(key);
  composeNormalize();
}

/** Turns a split part back into a part. */
export function composeUnsplit(key: string, state: 'in' | 'out' = 'out') {
  compose.split.delete(key);
  composeSetPart(key, state);
}

/**
 * The quick switch of a card: a footprint that is mapped is left out, and one that is left out is mapped. A part that
 * was split off goes back to a part, left out.
 */
export function composeToggle(item: Candidate) {
  if (composeIsBase(item.key)) return composeSetBase(item.key, compose.mode.get(item.key) !== 'in');
  const state = composePartState(item.key);
  if (state === 'split') return composeUnsplit(item.key, 'out');
  composeSetPart(item.key, state === 'in' ? 'out' : 'in');
}

/** The footprints in the order of the tree: each one, then what stands on it. */
export function composeTreeOrder(): Map<string, number> {
  const order = new Map<string, number>();
  const visit = (key: string) => {
    order.set(key, order.size);
    composeChildren(key).forEach((child) => visit(child.key));
  };
  compose.bases.forEach((entry) => visit(entry.item.key));
  return order;
}

/**
 * The number of the building each mapped footprint is in: one for the main building, and two and up for the
 * buildings split off, in the order of the tree. A footprint chosen for that stands in a base that is left out
 * is part of the main building.
 */
export function composeOwners(): Map<string, number> {
  const owner = new Map<string, number>();
  let next = 2;
  const walk = (key: string, number: number) => {
    composeChildren(key).forEach((child) => {
      const state = composePartState(child.key);
      if (state === 'cut') return;
      if (state === 'split') {
        const own = next++;
        owner.set(child.key, own);
        walk(child.key, own);
      } else {
        if (state === 'in') owner.set(child.key, number);
        walk(child.key, number);
      }
    });
  };
  compose.bases.forEach((entry) => {
    if (compose.mode.get(entry.item.key) === 'in') owner.set(entry.item.key, 1);
    walk(entry.item.key, 1);
  });
  return owner;
}

/** What a footprint lost to the parts that were split off or cut out of it, and which parts those are. */
export interface Losses {
  lost: Map<string, number>;
  taken: Map<string, Candidate[]>;
}

/**
 * For every footprint the area that other footprints took from it, by split or by cut. It is taken from what the
 * part stood on, up to the footprint that starts its building. A part inside another part that is cut out goes with it.
 */
export function composeLosses(): Losses {
  const lost = new Map<string, number>();
  const taken = new Map<string, Candidate[]>();
  allParts().forEach((part) => {
    const state = composePartState(part.key);
    if (state !== 'split' && state !== 'cut') return;
    let up = compose.parent.get(part.key);
    const chain: string[] = [];
    while (up) {
      chain.push(up);
      if (composeIsBase(up) || compose.split.has(up)) break;
      if (composePartState(up) === 'cut') return;
      up = compose.parent.get(up);
    }
    chain.forEach((key) => {
      lost.set(key, (lost.get(key) || 0) + part.area);
      taken.set(key, [...(taken.get(key) || []), part]);
    });
  });
  return { lost, taken };
}

/** The shape a footprint contributes now: its own, less what was taken from it. */
export function composeContribution(item: Candidate, losses: Losses = composeLosses()): Ring {
  let ring = item.ring;
  (losses.taken.get(item.key) || []).forEach((part) => {
    const rest = ringDifference(ring, part.ring);
    if (rest) ring = closedRing(rest);
  });
  return ring;
}
