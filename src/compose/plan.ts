import { composeDescends, composeNormalize, composeOwners, composePartState, composeTreeOrder } from './choices.js';
import { compose, virtualItem } from './state.js';
import { CONFIG } from '../config.js';
import { addressFor } from '../data/addresses.js';
import { choosePrimary, describe, heightOf, interiorShare, ownersOf, partTags, partUse, roundedHeight, shareInside, stackAbove } from '../data/candidates.js';
import { boundsOverlap, closedRing, ringArea, ringBounds, round1 } from '../geometry/local.js';
import { ringDifference, ringUnion, unionAll, unionShape } from '../geometry/rings.js';
import { FILL_KEYS, addressTags } from '../osm/address-tags.js';
import { resolveAddress } from '../osm/nearby.js';
import { classify, partsInside } from '../osm/existing.js';
import { outlineTags } from '../osm/tags.js';
import type { Candidate, EditorContext, OsmEntity, Point, Ring } from '../types.js';
import type { BaseEntry, BuildingPlan, GroupInfo, PartPlan, Plan, PlanEntry } from '../compose/types.js';

export function composeInit(loc: Point, candidates: Candidate[], nearby: Candidate[]) {
  const usable = (item: Candidate) => partUse(item.code) !== 'never';
  const pool = nearby.filter(usable);
  candidates.filter(usable).forEach((item) => {
    if (!pool.some((known) => known.key === item.key) && nearby.some((n) => boundsOverlap(n.bounds, item.bounds))) {
      pool.push(item);
    }
  });
  compose.loc = loc;
  compose.items = pool.slice(0, 40);
  compose.primaryKey = choosePrimary(nearby, candidates).key;
  compose.split = new Set();
  compose.cut = new Set();
  compose.mode = new Map();
  compose.include = new Set();
  compose.touched = new Set();
  compose.keepHoles = true;
  compose.groupOn = new Map();
  compose.groupHeight = new Map();
  compose.flat = false;
  compose.tags = true;
  compose.unionBases = true;
  compose.unionHeight = null;
  compose.existingAction = null;
  compose.removeParts = false;
  compose.fields = { ...CONFIG.addressFields };
  compose.addressChoice = new Map();
  compose.focus = null;
  compose.plan = null;
  composeLayout(true);
}

/**
 * Works out which footprints are bases, which base each other footprint stands on, what each part stands on (a
 * base, or a bigger part under it), and which roof pieces touch across the divide between bases.
 */
export function composeLayout(fresh: boolean) {
  const items = compose.items;
  const isBody = (item: Candidate) => CONFIG.baseCodes.includes(item.code);
  let bases = items.filter(isBody);
  if (!bases.length) {
    bases = items.filter(
      (item) => !items.some((other) => other.key !== item.key && stackAbove(other, items).some((above) => above.key === item.key)),
    );
  }
  const owner = new Map([...ownersOf(bases, items)].map(([key, base]) => [key, base.key]));
  const sorted = (list: Candidate[]) =>
    list.slice().sort((a, b) => (Math.abs(heightOf(a) - heightOf(b)) > 0.05 ? heightOf(a) - heightOf(b) : b.area - a.area));
  compose.bases = bases.map((base) => ({
    item: base,
    parts: sorted(items.filter((item) => owner.get(item.key) === base.key)),
  }));

  // What each part stands on: the smallest bigger part that holds it, or else its base.
  compose.parent = new Map();
  compose.bases.forEach((entry) =>
    entry.parts.forEach((part) => {
      const holders = entry.parts
        .filter(
          (other) =>
            other.key !== part.key &&
            other.area > part.area + 0.01 &&
            heightOf(other) <= heightOf(part) + 0.05 &&
            (shareInside(part, other) >= 0.8 || interiorShare(part, other) >= 0.5),
        )
        .sort((a, b) => a.area - b.area);
      compose.parent.set(part.key, holders.length ? holders[0].key : entry.item.key);
    }),
  );

  if (fresh) {
    const root =
      compose.bases.find((entry) => entry.item.key === compose.primaryKey) ||
      compose.bases.find((entry) => entry.parts.some((part) => part.key === compose.primaryKey)) ||
      compose.bases[0];
    compose.mode = new Map(compose.bases.map((entry) => [entry.item.key, entry === root ? 'in' : 'ignore']));
    compose.include = new Set();
    compose.touched = new Set();
    compose.bases.forEach((entry) =>
      entry.parts.forEach((part) => {
        if (partUse(part.code) === 'default') compose.include.add(part.key);
      }),
    );
  }

  // Roof pieces of different bases that touch across the divide between the bases.
  const parent = new Map<string, string>();
  const find = (key: string): string =>
    parent.get(key) === key ? key : (parent.set(key, find(parent.get(key) as string)), parent.get(key) as string);
  const all = compose.bases.flatMap((entry) => entry.parts.map((part) => ({ part, base: entry.item.key })));
  all.forEach(({ part }) => parent.set(part.key, part.key));
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      if (all[i].base === all[j].base || !boundsOverlap(all[i].part.bounds, all[j].part.bounds)) continue;
      if (ringUnion(all[i].part.ring, all[j].part.ring)) parent.set(find(all[i].part.key), find(all[j].part.key));
    }
  }
  const byRoot = new Map<string, Candidate[]>();
  all.forEach(({ part }) => {
    const key = find(part.key);
    byRoot.set(key, [...(byRoot.get(key) || []), part]);
  });
  compose.groups = [];
  byRoot.forEach((members) => {
    if (members.length < 2) return;
    const ring = unionAll(members);
    if (!ring) return;
    const heights = [...new Set(members.map(roundedHeight))].sort((a, b) => a - b);
    compose.groups.push({ id: `g${compose.groups.length}`, keys: members.map((m) => m.key), heights, ring: closedRing(ring), members });
  });
}

export function composeUnionHeight(baseItems: Candidate[]) {
  const options = [...new Set(baseItems.map(roundedHeight))].sort((a, b) => a - b);
  if (compose.unionHeight !== null && options.includes(compose.unionHeight)) return { options, value: compose.unionHeight };
  const largest = baseItems.slice().sort((a, b) => b.area - a.area)[0];
  return { options, value: roundedHeight(largest) };
}

/** The building for one set of bases: outline, parts and what to do with a building already there. */
export function composeBuilding(ctx: EditorContext, entry: PlanEntry, plan: Plan): BuildingPlan | null {
  const s = compose;
  const baseItems = entry.bases.map((base) => base.item);
  let shape = null;
  if (baseItems.length === 1) shape = { ring: baseItems[0].ring, holes: [] };
  else {
    const plain = unionAll(baseItems);
    shape = plain ? { ring: plain, holes: [] } : unionShape(baseItems);
  }
  if (!shape) {
    plan.notes.push('The main building is in pieces that do not touch. Leave one of them out.');
    return null;
  }
  const outlineRing = shape.ring;
  // Bases that close in a courtyard leave a hole. The outline keeps it unless the user fills it in.
  const closedIn = shape.holes;
  const holes = s.keepHoles ? closedIn : [];
  const merged = baseItems.length > 1 && s.unionBases;
  const uppers: any[] = [];
  entry.bases.forEach((base) =>
    base.parts.forEach((part) => {
      if (composePartState(part.key) === 'in') uppers.push(part);
    }),
  );

  let ground: Candidate | null = null;
  const baseParts: Candidate[] = [];
  if (merged) {
    const { value } = composeUnionHeight(baseItems);
    const tallest = baseItems.slice().sort((a, b) => b.area - a.area)[0];
    ground = virtualItem('body', outlineRing, value, tallest.code);
    ground.holes = holes;
  } else if (baseItems.length === 1) {
    ground = baseItems[0];
  } else {
    baseParts.push(...baseItems);
  }

  let upperItems = uppers.slice();
  if (entry.main) {
    plan.unionInfo = {
      shown: baseItems.length > 1,
      feasible: true,
      height: baseItems.length > 1 ? composeUnionHeight(baseItems) : null,
      holes: closedIn.map((ring) => Math.round(ringArea(ring))),
    };
    plan.groupInfo = new Map();
  }
  s.groups.forEach((group) => {
    const here = group.members.filter((member) => entry.bases.some((base) => base.parts.some((part) => part.key === member.key)));
    const owners = new Set(here.map((member) => entry.bases.findIndex((base) => base.parts.includes(member))));
    if (!entry.main || here.length < 2 || owners.size < 2) return;
    const heights = [...new Set(here.map(roundedHeight))].sort((a, b) => a - b);
    const spread = heights[heights.length - 1] - heights[0];
    const info: GroupInfo = {
      enabled: true,
      reason: '',
      heights,
      count: here.length,
      on: s.groupOn.has(group.id)
        ? (s.groupOn.get(group.id) as boolean)
        : spread <= CONFIG.unionDefaultSpread && here.every((member) => partUse(member.code) === 'default'),
    };
    let ring: Ring | null = null;
    if (!merged) {
      info.enabled = false;
      info.reason = 'Merge the bases into one body first.';
    } else if (here.some((member) => !upperItems.some((item) => item.key === member.key))) {
      info.enabled = false;
      info.reason = 'Include all the pieces to merge them.';
    } else {
      ring = unionAll(here);
      if (!ring) {
        info.enabled = false;
        info.reason = 'The pieces do not share a wall.';
      }
    }
    plan.groupInfo.set(group.id, info);
    if (info.enabled && info.on && !s.flat && ring) {
      const chosen = s.groupHeight.get(group.id);
      const value = chosen !== undefined && heights.includes(chosen) ? chosen : heights[heights.length - 1];
      info.height = value;
      const sample = here.slice().sort((a, b) => heightOf(b) - heightOf(a))[0];
      const virtual = virtualItem(`merge-${group.id}`, ring, value, sample.code);
      virtual.mergedFrom = here;
      upperItems = upperItems.filter((item) => !here.some((member) => member.key === item.key));
      upperItems.push(virtual);
    }
  });

  const cluster = [...(ground ? [ground] : []), ...baseParts, ...upperItems];
  const tagsOf = (item: Candidate) => {
    const tags = partTags(item, cluster);
    const kind = CONFIG.partKinds[item.code];
    if (kind) tags['building:part'] = kind;
    return tags;
  };
  const top = Math.max(...cluster.map(heightOf));
  const chosen = baseItems.slice().sort((a, b) => b.area - a.area)[0];
  const outlineBase = outlineTags(chosen.props);
  delete outlineBase.height;
  if (top >= CONFIG.minHeight) outlineBase.height = String(round1(top));
  // The address of the cadastre, with the values that the map writes another way written the map's way.
  const resolved = resolveAddress(ctx, addressFor([...baseItems].sort((a, b) => b.area - a.area)), outlineRing, Object.fromEntries(s.addressChoice));
  const record = resolved.record;
  if (s.tags) Object.assign(outlineBase, addressTags(record, s.fields));

  const parts: any[] = [];
  if (!s.flat) {
    const rows = [
      ...baseParts.map((item) => ({ item, role: 'base' })),
      ...upperItems.map((item) => ({ item, role: 'upper' })),
    ];
    rows.forEach(({ item, role }) => parts.push({ item, role, tags: tagsOf(item), ring: item.ring }));
  }
  const needsGround = !s.flat && upperItems.length > 0;
  const groundPart: PartPlan | null = ground && needsGround ? { item: ground, role: 'ground', tags: tagsOf(ground), ring: ground.ring } : null;

  const building: BuildingPlan = {
    address: record,
    addressChecks: resolved.checks,
    main: entry.main,
    number: entry.main ? 1 : 2,
    flat: s.flat,
    outline: { ring: outlineRing, holes, tags: outlineBase },
    ground: groundPart,
    parts,
    top,
    existing: null,
    options: [],
    blocked: false,
    bases: baseItems,
  };

  const probe = virtualItem('outline', outlineRing, top, 'A101');
  const found = classify(ctx, s.loc as Point, probe, false, true);
  if (found.outline) {
    const ring = ctx.graph().childNodes(found.outline).map((node: OsmEntity) => node.loc);
    const olds = partsInside(ctx, found.outline);
    const options = [
      { value: 'update', label: `Update its outline${olds.length ? ` (it has ${olds.length} part${olds.length === 1 ? '' : 's'})` : ''}`, enabled: found.kind !== 'create' && (!found.relation || holes.length > 0), reason: found.relation && !holes.length ? 'It is a multipolygon and the new outline has no hole.' : '' },
      { value: 'parts', label: 'Add the selection to it as parts', enabled: found.kind === 'container' && !s.flat && !holes.length && !found.relation, reason: holes.length || found.relation ? 'Not for a building with a hole.' : found.kind !== 'container' ? 'Only when the selection lies inside it.' : 'Not with a building without parts.' },
      { value: 'create', label: 'Ignore it and create a new building', enabled: true, reason: '' },
      { value: 'tags', label: 'Only set its address and name, keep its shape', enabled: Object.keys(outlineBase).some((key) => FILL_KEYS.includes(key)), reason: 'The cadastre has no address for it.' },
    ];
    if (found.kind === 'create') options[0].enabled = false;
    const fallback = { update: 'update', container: 'parts', conflict: null, create: 'create' }[found.kind];
    let action = entry.main ? s.existingAction : null;
    if (!entry.main) action = found.kind === 'update' ? 'update' : 'create';
    if (!action || !options.find((option) => option.value === action && option.enabled)) {
      action = options.find((option) => option.value === fallback && option.enabled) ? fallback : null;
    }
    if (found.kind === 'create' && found.inside) action = 'create';
    building.existing = {
      kind: found.kind,
      way: found.outline,
      relation: found.relation || null,
      ring,
      olds,
      action,
      removeParts: s.flat ? true : entry.main && s.removeParts,
      inside: Boolean(found.inside),
    };
    building.options = options;
    if (found.kind === 'create') building.existing = found.inside ? { ...building.existing, action: 'create' } : null;
    if (entry.main && building.existing && !action) {
      building.blocked = true;
      plan.notes.push('An existing building here differs a lot in size. Choose what to do with it.');
    }
  }
  return building;
}

/** A footprint that starts a building, what is left of its shape, the parts still standing on it, and the buildings split off. */
interface Expanded {
  item: Candidate;
  parts: Candidate[];
  extras: BaseEntry[];
}

/**
 * The part of a building that starts at a base, or at a part that was split off. A part that is split off becomes
 * a building of its own, and the building it left loses its footprint, so it keeps the rest of its shape. A part that
 * is cut out is not mapped, and the building loses its footprint the same way. What stands on a part goes with it:
 * with the building it became, or away when it was cut out. The footprints that stand on a split part are parts of
 * that building, so the same rules run again inside it.
 */
function composeExpandRoot(root: Candidate, parts: Candidate[], plan: Plan): Expanded | null {
  const order = composeTreeOrder();
  const removable = parts.filter((part) => ['split', 'cut'].includes(composePartState(part.key)));
  // Only the outermost ones: a part that stands on another one that is split or cut goes along with it.
  const removals = removable
    .filter((part) => !removable.some((other) => other.key !== part.key && composeDescends(part.key, other.key)))
    .sort((a, b) => (order.get(a.key) as number) - (order.get(b.key) as number));
  let ring = root.ring;
  const extras: BaseEntry[] = [];
  const gone = new Set<string>();
  for (const part of removals) {
    const split = composePartState(part.key) === 'split';
    const rest = ringDifference(ring, part.ring);
    if (!rest) {
      plan.notes.push(`${describe(part)} is not against the edge of what it stands on, so it cannot be ${split ? 'split off' : 'cut out'}.`);
      return null;
    }
    ring = closedRing(rest);
    const under = parts.filter((other) => other.key !== part.key && composeDescends(other.key, part.key));
    gone.add(part.key);
    under.forEach((other) => gone.add(other.key));
    if (split) {
      const inner = composeExpandRoot(part, under, plan);
      if (!inner) return null;
      extras.push({ item: inner.item, parts: inner.parts }, ...inner.extras);
    }
  }
  return {
    item: { ...root, ring, bounds: ringBounds(ring), area: ringArea(ring) },
    parts: parts.filter((part) => !gone.has(part.key)),
    extras,
  };
}

/** Every footprint that stands on another one, at any depth. */
function composeBelow(key: string): Candidate[] {
  return compose.bases.flatMap((entry) => entry.parts).filter((part) => composeDescends(part.key, key));
}

export function composePlan(ctx: EditorContext): Plan {
  composeNormalize();
  const s = compose;
  const owner = composeOwners();
  const plan: Plan = { buildings: [], ignored: [], cut: [], owner, notes: [], ok: false, unionInfo: null, groupInfo: new Map() };
  const inBases: BaseEntry[] = [];
  const extras: BaseEntry[] = [];
  const take = (root: Candidate, parts: Candidate[]) => {
    const expanded = composeExpandRoot(root, parts, plan);
    if (!expanded) return false;
    inBases.push({ item: expanded.item, parts: expanded.parts });
    extras.push(...expanded.extras);
    return true;
  };
  for (const base of s.bases) {
    if (s.mode.get(base.item.key) === 'in') {
      if (!take(base.item, base.parts)) return finishPlan(plan);
      continue;
    }
    // A base that is left out can still have parts the user mapped: they stand in for it, and the biggest
    // of them gives the outline. Only those that do not stand on another mapped part start the building.
    const mapped = base.parts.filter((part) => composePartState(part.key) === 'in');
    const tops = mapped.filter((part) => !mapped.some((other) => other.key !== part.key && composeDescends(part.key, other.key)));
    for (const top of tops) if (!take(top, composeBelow(top.key))) return finishPlan(plan);
  }
  const entries: PlanEntry[] = [];
  if (inBases.length) entries.push({ bases: inBases, main: true });
  extras.forEach((base) => entries.push({ bases: [base], main: false }));
  if (!entries.length) {
    plan.notes.push('Nothing to map. Put a footprint in the building.');
    return finishPlan(plan);
  }
  for (const entry of entries) {
    const building = composeBuilding(ctx, entry, plan);
    if (!building) return finishPlan(plan);
    building.number = (owner.get(entry.bases[0].item.key) as number) || (entry.main ? 1 : plan.buildings.length + 1);
    plan.buildings.push(building);
  }
  plan.ok = !plan.buildings.some((building) => building.blocked);
  return finishPlan(plan);
}

/** Lists the footprints that are not mapped, and the parts that were cut out, once the buildings are known. */
function finishPlan(plan: Plan): Plan {
  const cut = compose.bases.flatMap((entry) => entry.parts).filter((part) => composePartState(part.key) === 'cut');
  const insideCut = (key: string) => cut.some((part) => composeDescends(key, part.key));
  plan.cut = cut;
  plan.ignored = compose.items.filter((item) => !plan.owner.has(item.key) && !cut.some((part) => part.key === item.key) && !insideCut(item.key));
  return plan;
}

