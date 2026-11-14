import { compose, virtualItem } from './state.js';
import { CONFIG } from '../config.js';
import { addressFor } from '../data/addresses.js';
import { choosePrimary, describe, heightOf, ownersOf, partTags, partUse, roundedHeight, stackAbove } from '../data/candidates.js';
import { boundsOverlap, closedRing, ringArea, ringBounds, round1 } from '../geometry/local.js';
import { ringDifference, ringUnion, unionAll, unionShape } from '../geometry/rings.js';
import { FILL_KEYS, addressTags } from '../osm/address-tags.js';
import { classify, insideRing, partsInside } from '../osm/existing.js';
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
  compose.promoted = new Set();
  compose.split = new Set();
  compose.cut = new Set();
  compose.mode = new Map();
  compose.include = new Set();
  compose.groupOn = new Map();
  compose.groupHeight = new Map();
  compose.flat = false;
  compose.tags = true;
  compose.unionBases = true;
  compose.unionHeight = null;
  compose.existingAction = null;
  compose.removeParts = false;
  compose.fields = { ...CONFIG.addressFields };
  compose.focus = null;
  compose.plan = null;
  composeLayout(true);
}

/**
 * Works out which footprints are bases, which base each other footprint stands on, and
 * which roof pieces touch across the divide between bases. A part can be promoted to a
 * base on purpose, for a footprint the service draws as the whole lot or yard.
 */
export function composeLayout(fresh: boolean) {
  const items = compose.items;
  const isBody = (item: Candidate) => CONFIG.baseCodes.includes(item.code) || compose.promoted.has(item.key);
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
    promoted: compose.promoted.has(base.key),
    parts: sorted(items.filter((item) => owner.get(item.key) === base.key)),
  }));

  if (fresh) {
    const root =
      compose.bases.find((entry) => entry.item.key === compose.primaryKey) ||
      compose.bases.find((entry) => entry.parts.some((part) => part.key === compose.primaryKey)) ||
      compose.bases[0];
    compose.mode = new Map(compose.bases.map((entry) => [entry.item.key, entry === root ? 'in' : 'ignore']));
    compose.include = new Set();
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

/** Turns a part into a building of its own, or back into a part. */
export function composeTogglePromoted(key: string) {
  const before = new Map(compose.bases.flatMap((entry) => entry.parts.map((part) => [part.key, entry.item.key])));
  if (compose.promoted.has(key)) {
    compose.promoted.delete(key);
    compose.mode.delete(key);
    composeLayout(false);
    const unpromoted = compose.items.find((item) => item.key === key);
    if (unpromoted && !compose.include.has(key) && partUse(unpromoted.code) === 'default') {
      compose.include.add(key);
    }
  } else {
    compose.promoted.add(key);
    compose.mode.set(key, 'in');
    // The footprint it stood on was the lot or yard, so it leaves the building.
    const yard = before.get(key);
    if (yard && compose.mode.get(yard) === 'in') compose.mode.set(yard, 'ignore');
    composeLayout(false);
    compose.include.delete(key);
    compose.bases.forEach((entry) =>
      entry.parts.forEach((part) => {
        if (partUse(part.code) === 'default' && !compose.include.has(part.key) && !before.has(part.key)) compose.include.add(part.key);
      }),
    );
  }
  compose.bases.forEach((entry) => {
    if (!compose.mode.has(entry.item.key)) compose.mode.set(entry.item.key, 'ignore');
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
    plan.notes.push('The bases in this building do not share a wall. Set one of them to a separate building.');
    return null;
  }
  const outlineRing = shape.ring;
  const holes = shape.holes;
  const merged = baseItems.length > 1 && s.unionBases;
  const uppers: any[] = [];
  entry.bases.forEach((base) =>
    base.parts.forEach((part) => {
      if (s.include.has(part.key)) uppers.push(part);
      else plan.ignored.push(part);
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
      holes: holes.map((ring) => Math.round(ringArea(ring))),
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
  const record = addressFor([...baseItems].sort((a, b) => b.area - a.area));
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
    main: entry.main,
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

/**
 * A part marked as split off becomes a building of its own and the base loses its footprint,
 * so the base keeps the rest of its shape. A part marked as cut is not mapped at all, but the
 * base loses its footprint the same way. Parts standing on either go with it.
 */
export function composeExpand(base: BaseEntry, plan: Plan): { main: BaseEntry; extra: BaseEntry[] } | null {
  const splits = base.parts.filter((part) => compose.split.has(part.key));
  const cuts = base.parts.filter((part) => compose.cut.has(part.key) && !compose.split.has(part.key) && !compose.include.has(part.key));
  if (!splits.length && !cuts.length) return { main: base, extra: [] };
  let ring = base.item.ring;
  const extra = [];
  const dropped = new Set<string>();
  for (const part of [...splits, ...cuts]) {
    const rest = ringDifference(ring, part.ring);
    if (!rest) {
      const how = compose.split.has(part.key) ? 'split off' : 'cut out';
      plan.notes.push(`${describe(part)} is not against the edge of its base, so it cannot be ${how}.`);
      return null;
    }
    ring = closedRing(rest);
    const standing = base.parts.filter((other) => other.key !== part.key && !compose.split.has(other.key) && insideRing(other, part.ring));
    if (compose.split.has(part.key)) {
      extra.push({ item: part, promoted: false, parts: standing });
    } else {
      plan.ignored.push(part);
      standing.forEach((other) => dropped.add(other.key));
    }
  }
  const moved = new Set([...extra.flatMap((entry) => entry.parts.map((part) => part.key)), ...dropped]);
  const item = { ...base.item, ring, bounds: ringBounds(ring), area: ringArea(ring) };
  return {
    main: {
      item,
      promoted: base.promoted,
      parts: base.parts.filter((part) => !compose.split.has(part.key) && !compose.cut.has(part.key) && !moved.has(part.key)),
    },
    extra,
  };
}

export function composePlan(ctx: EditorContext): Plan {
  const s = compose;
  const plan: Plan = { buildings: [], ignored: [], notes: [], ok: false, unionInfo: null, groupInfo: new Map() };
  const inBases: BaseEntry[] = [];
  const entries: PlanEntry[] = [];
  const extras: BaseEntry[] = [];
  for (const base of s.bases) {
    const mode = s.mode.get(base.item.key);
    if (mode === 'ignore') {
      plan.ignored.push(base.item, ...base.parts);
      continue;
    }
    const expanded = composeExpand(base, plan);
    if (!expanded) return plan;
    if (mode === 'in') inBases.push(expanded.main);
    else entries.push({ bases: [expanded.main], main: false });
    extras.push(...expanded.extra);
  }
  if (inBases.length) entries.unshift({ bases: inBases, main: true });
  extras.forEach((base) => entries.push({ bases: [base], main: false }));
  if (!entries.length) {
    plan.notes.push('Choose at least one base to map.');
    return plan;
  }
  for (const entry of entries) {
    const building = composeBuilding(ctx, entry, plan);
    if (!building) return plan;
    plan.buildings.push(building);
  }
  plan.ok = !plan.buildings.some((building) => building.blocked);
  return plan;
}
