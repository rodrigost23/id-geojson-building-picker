import { CONFIG } from '../config.js';
import { addressFor } from '../data/addresses.js';
import { describe, heightOf, overlappingParts, partTags, representativePoints, stackAbove } from '../data/candidates.js';
import { toast } from '../editor/toast.js';
import { ringDifference, ringUnion } from '../geometry/rings.js';
import { createSnapper } from '../geometry/snapper.js';
import { addPartsTo, newBuildingActions, replaceGeometryAction } from '../osm/actions.js';
import { applyTagsOnly, tagsOnlyText } from '../osm/address-tags.js';
import { addressTagsNear } from '../osm/nearby.js';
import { addChangesetSource } from '../osm/changeset.js';
import { classify, findExistingBuilding, hasPartsInside, insideRing, isMappedPart, partsInside } from '../osm/existing.js';
import { heightValue, outlineTags, withSource } from '../osm/tags.js';
import type { Candidate, Classification, EditorContext, OsmGraph, Point, Ring } from '../types.js';

/** The footprint becomes a part of the bigger building it lies inside. */
export function addToContainer(ctx: EditorContext, plan: Classification, primary: Candidate, tiers: Candidate[], candidates: Candidate[]) {
  if (!plan.outline || !plan.ring) return;
  const outline = ctx.graph().entity(plan.outline.id);
  const ring = plan.ring;
  const pool = candidates.filter((c) => insideRing(c, ring));
  const outlineHeight = Number(outline.tags.height);
  const tagsFor = (item: Candidate) => {
    const tags = partTags(item, pool);
    if (
      !tags.min_height &&
      Number.isFinite(outlineHeight) &&
      outlineHeight >= 0.5 &&
      heightOf(item) > outlineHeight + 0.05
    ) {
      tags.min_height = String(Math.round(outlineHeight * 10) / 10);
    }
    return tags;
  };
  const items = [primary, ...tiers].filter((item) => !isMappedPart(ctx, item));
  if (!items.length) {
    toast('This footprint and the ones on it are already mapped as parts.');
    return;
  }
  const ground =
    !hasPartsInside(ctx, outline, ring) && Number.isFinite(outlineHeight)
      ? withSource({ 'building:part': 'yes', height: String(outline.tags.height) })
      : !hasPartsInside(ctx, outline, ring)
        ? withSource({ 'building:part': 'yes' })
        : null;
  const top = Math.max(...items.map(heightOf));
  const result = addPartsTo(ctx, outline.id, items, tagsFor, ground, top);
  if (!result) {
    toast('Footprint has too few points.');
    return;
  }
  ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
  ctx.select([outline.id]);
  toast(`Added ${items.length} part(s) to the building here: ${items.map(describe).join('; ')}`);
}

/** Adds or updates the outline from the footprint, then the tiers on it as parts. */
export function addFootprint(ctx: EditorContext, loc: Point, primary: Candidate, candidates: Candidate[], forceNew: boolean, tiersOverride = null, replace = false, single = false) {
  let plan = classify(ctx, loc, primary, forceNew);
  // One building without parts: the existing outline, if any, takes this footprint.
  if (single && plan.outline) plan = { kind: 'update', outline: plan.outline };
  // Picked on purpose to replace: the existing outline takes the shape of the footprint.
  if (replace && plan.outline && plan.kind !== 'update') plan = { kind: 'update', outline: plan.outline };
  // A set picked on purpose from the menu is added even when its size differs.
  if (plan.kind === 'conflict' && tiersOverride) plan = { kind: 'create' };
  if (plan.kind === 'conflict') {
    toast(
      'An existing building here differs a lot in size from the footprint. Nothing changed. ' +
        'Use Alt+Ctrl+click to create a new one.',
    );
    return;
  }
  const tiers = tiersOverride || overlappingParts(primary, candidates);
  const tallest = Math.max(...[primary, ...tiers].map(heightOf));
  const fill = addressTagsNear(ctx, addressFor([primary, ...tiers]), primary.ring);
  if (CONFIG.sourceTag) fill.source = CONFIG.sourceTag;
  if (plan.kind === 'container') {
    addToContainer(ctx, plan, primary, tiers, candidates);
    return;
  }

  let outlineId;
  let removed = 0;
  if (plan.kind === 'update') {
    // A building replaced on purpose also loses the parts it had. The outline must not
    // reuse their nodes, and they are deleted after it, so no node it uses is removed.
    const iD = (ctx && ctx.lib) || window.iD;
    const old = replace || single ? partsInside(ctx, plan.outline) : [];
    const action = replaceGeometryAction(ctx, plan.outline, { ...primary, fill }, false, null, old.map((part) => part.id));
    if (!action) {
      toast('Footprint has too few points.');
      return;
    }
    removed = old.length;
    ctx.perform(
      action,
      ...old.map((part) => iD.actionDeleteWay(part.id)),
      'Update building outline from Rio buildings service',
    );
    outlineId = plan.outline.id;
  } else {
    const built = newBuildingActions(ctx, primary, outlineTags(primary.props, fill));
    if (!built) {
      toast('Footprint has too few points.');
      return;
    }
    ctx.perform(...built.actions, 'Add building from Rio buildings service');
    outlineId = built.wayId;
  }
  ctx.select([outlineId]);

  if (single) {
    const way = ctx.graph().entity(outlineId);
    const height = tallest >= CONFIG.minHeight ? String(Math.round(tallest * 10) / 10) : null;
    if (height && way.tags.height !== height) {
      ctx.perform((g: OsmGraph) => g.replace(g.entity(outlineId).update({ tags: { ...g.entity(outlineId).tags, height } })), 'Set building height from Rio buildings service');
    }
    toast(
      `${plan.kind === 'update' ? 'Updated the existing building' : 'Building added'} as a single building` +
        `${height ? `, ${height} m` : ''}${removed ? `, removed ${removed} part(s)` : ''}.`,
    );
    return;
  }

  const cluster = [primary, ...tiers];
  const todo = tiers.filter((tier) => !isMappedPart(ctx, tier));
  const needGround = tiers.length > 0 && !isMappedPart(ctx, primary);
  const verb =
    plan.kind === 'update'
      ? `Updated the existing building outline${removed ? ` and removed ${removed} part(s)` : ''}`
      : `Building added (${describe(primary)})`;
  if (!todo.length && !needGround) {
    toast(`${verb}.`);
    return;
  }
  const outline = ctx.graph().entity(outlineId);
  const groundTags = needGround ? partTags(primary, cluster) : null;
  const top = Math.max(...cluster.map(heightOf));
  const result = addPartsTo(ctx, outlineId, todo, (item) => partTags(item, cluster), groundTags, top);
  if (!result) {
    toast(`${verb}.`);
    return;
  }
  ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
  ctx.select([outline.id]);
  toast(`${verb} with ${result.described.length} part(s).`);
}

/** The footprint and the part on its edge become two buildings that share a wall. */
export function addAsTwoBuildings(ctx: EditorContext, primary: Candidate, part: Candidate) {
  const rest = ringDifference(primary.ring, part.ring);
  if (!rest) {
    toast('The part is not against the edge of the footprint, so it cannot be split in two buildings.');
    return;
  }
  const tagsOf = (item: Candidate) => {
    const tags = { ...CONFIG.baseTags };
    const height = heightValue(item.props);
    if (height) tags.height = height;
    return tags;
  };
  const snapper = createSnapper(ctx, [rest, part.ring]);
  const lower = newBuildingActions(ctx, { ring: rest }, tagsOf(primary), snapper);
  const upper = newBuildingActions(ctx, { ring: part.ring }, tagsOf(part), snapper);
  if (!lower || !upper) {
    toast('Footprint has too few points.');
    return;
  }
  ctx.perform(
    ...snapper.nodeActions(),
    ...lower.actions,
    ...upper.actions,
    ...snapper.insertActions(),
    'Add two buildings from Rio buildings service',
  );
  ctx.select([lower.wayId, upper.wayId]);
  toast(`Added two buildings: ${describe(primary)} and ${describe(part)}.`);
}

/**
 * One building around the footprints, with a part for each of them and for what stands
 * on them: the way a single church or school with several bodies is mapped.
 */
export function addAsGroup(ctx: EditorContext, bases: Candidate[], candidates: Candidate[], flat = false) {
  let outline: Ring | null = bases[0].ring;
  for (const base of bases.slice(1)) {
    outline = outline && ringUnion(outline, base.ring);
  }
  if (!outline) {
    toast('These footprints do not share a wall, so they cannot get one outline.');
    return;
  }
  const parts: any[] = [];
  [...bases, ...bases.flatMap((base) => stackAbove(base, candidates))].forEach((item) => {
    if (!parts.some((known) => known.key === item.key)) parts.push(item);
  });
  const top = Math.max(...parts.map(heightOf));
  const tags = { ...CONFIG.baseTags };
  if (top >= CONFIG.minHeight) tags.height = String(Math.round(top * 10) / 10);
  const built = newBuildingActions(ctx, { ring: outline }, tags);
  if (!built) {
    toast('Footprint has too few points.');
    return;
  }
  ctx.perform(...built.actions, 'Add building from Rio buildings service');
  if (flat) {
    ctx.select([built.wayId]);
    toast(`Building added${tags.height ? `, ${tags.height} m` : ''}.`);
    return;
  }
  const result = addPartsTo(ctx, built.wayId, parts, (item) => partTags(item, parts), null, top);
  if (!result) {
    toast('Building added.');
    ctx.select([built.wayId]);
    return;
  }
  ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
  ctx.select([built.wayId]);
  toast(`Building added with ${result.described.length} part(s): ${result.described.join('; ')}`);
}

/** Alt+Shift+click: the building already mapped here gets the address and name, and keeps its shape. */
export function tagsOnlyAt(ctx: EditorContext, loc: Point, primary: Candidate, candidates: Candidate[]) {
  const found = findExistingBuilding(ctx, representativePoints(primary, loc));
  if (!found) {
    toast('No building is mapped here yet.');
    return;
  }
  const wanted = addressTagsNear(ctx, addressFor([primary, ...overlappingParts(primary, candidates)]), primary.ring);
  if (!Object.keys(wanted).length) {
    toast('The cadastre has no address for this footprint.');
    return;
  }
  let result = { set: [] as string[], kept: [] as string[] };
  ctx.batch(() => {
    result = applyTagsOnly(ctx, found.way.id, CONFIG.sourceTag ? { ...wanted, source: CONFIG.sourceTag } : wanted);
  });
  if (result.set.length) addChangesetSource(ctx);
  ctx.select([found.way.id]);
  toast(tagsOnlyText(result));
}
