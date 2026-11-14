import { composeRender } from './panel.js';
import { composePlan } from './plan.js';
import { compose } from './state.js';
import { heightOf } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { round1 } from '../geometry/local.js';
import { addPartsTo, newBuildingActions, replaceGeometryAction } from '../osm/actions.js';
import { applyTagsOnly, fillMissing, tagsOnlyText } from '../osm/address-tags.js';
import { addChangesetSource } from '../osm/changeset.js';
import { hasPartsInside, isMappedPart, partsInside } from '../osm/existing.js';
import { createMultipolygonBuilding, updateMultipolygonBuilding } from '../osm/multipolygon.js';
import { withSource } from '../osm/tags.js';
import type { Candidate, EditorContext, OsmGraph, Tags } from '../types.js';
import type { BuildingPlan } from '../compose/types.js';

/** Runs one building of the plan against the editor. */
export function composeExecute(ctx: EditorContext, building: BuildingPlan) {
  const iD = (ctx && ctx.lib) || window.iD;
  const existing = building.existing;
  const action = existing ? existing.action : 'create';
  const tagMap = new Map(building.parts.map((part) => [part.item.key, part.tags]));
  if (building.ground) tagMap.set(building.ground.item.key, building.ground.tags);

  if (action === 'tags' && existing) {
    const tagId = existing.relation ? existing.relation.id : existing.way.id;
    const result = applyTagsOnly(ctx, tagId, building.outline.tags);
    return { id: tagId, text: tagsOnlyText(result) };
  }

  if (action === 'parts' && existing) {
    const outline = ctx.graph().entity(existing.way.id);
    const outlineHeight = Number(outline.tags.height);
    const rows = [...(building.ground ? [building.ground] : []), ...building.parts];
    const items = rows.map((row) => row.item).filter((item) => !isMappedPart(ctx, item));
    if (!items.length) return { id: outline.id, text: 'Everything selected is already mapped as parts here.' };
    const tagsFor = (item: Candidate) => {
      const tags = { ...tagMap.get(item.key) };
      if (!tags.min_height && Number.isFinite(outlineHeight) && outlineHeight >= 0.5 && heightOf(item) > outlineHeight + 0.05) {
        tags.min_height = String(round1(outlineHeight));
      }
      return tags;
    };
    const empty = !hasPartsInside(ctx, outline, existing.ring);
    const groundTags = empty
      ? Number.isFinite(outlineHeight)
        ? withSource({ 'building:part': 'yes', height: String(outline.tags.height) })
        : withSource({ 'building:part': 'yes' })
      : null;
    const result = addPartsTo(ctx, outline.id, items, tagsFor, groundTags, Math.max(...items.map(heightOf)));
    if (!result) return { id: outline.id, text: 'Footprint has too few points.' };
    ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
    applyTagsOnly(ctx, outline.id, building.outline.tags);
    return { id: outline.id, text: `Added ${items.length} part(s) to the building here.` };
  }

  let outlineId: any;
  let removed = 0;
  const needsRelations = Boolean(building.outline.holes && building.outline.holes.length) && action !== 'tags';
  if (needsRelations && (!iD.osmRelation || !iD.actionDeleteRelation)) {
    return { id: null, text: 'This editor does not give the script access to relations, so a building with a hole cannot be made. Nothing changed.' };
  }
  if (action === 'update' && building.outline.holes && building.outline.holes.length) {
    const made = updateMultipolygonBuilding(ctx, building);
    if (!made) return { id: null, text: 'Footprint has too few points.' };
    return { id: made.id, text: made.text };
  }
  if (action === 'update' && existing) {
    const olds = existing.removeParts ? partsInside(ctx, existing.way) : [];
    const replace = replaceGeometryAction(ctx, existing.way, { ring: building.outline.ring, props: {} }, true, null, olds.map((part) => part.id));
    if (!replace) return { id: null, text: 'Footprint has too few points.' };
    ctx.perform(replace, ...olds.map((part) => iD.actionDeleteWay(part.id)), 'Update building outline from Rio buildings service');
    outlineId = existing.way.id;
    removed = olds.length;
    const wanted = building.outline.tags;
    ctx.perform((g: OsmGraph) => {
      const way = g.entity(outlineId);
      const tags = { ...way.tags };
      if (wanted.height) {
        const current = Number(tags.height);
        if (building.flat || !Number.isFinite(current) || current < Number(wanted.height)) tags.height = wanted.height;
      }
      return g.replace(way.update({ tags: fillMissing(tags, wanted).tags }));
    }, 'Set building tags from Rio buildings service');
  } else if (building.outline.holes && building.outline.holes.length) {
    const made = createMultipolygonBuilding(ctx, building);
    if (!made) return { id: null, text: 'Footprint has too few points.' };
    const height = building.outline.tags.height ? `, ${building.outline.tags.height} m` : '';
    return {
      id: made.id,
      text: `Added a building with ${building.outline.holes.length} hole(s)${height}${made.parts ? ` and ${made.parts} part(s)` : ''}.`,
    };
  } else {
    const built = newBuildingActions(ctx, { ring: building.outline.ring }, building.outline.tags);
    if (!built) return { id: null, text: 'Footprint has too few points.' };
    ctx.perform(...built.actions, 'Add building from Rio buildings service');
    outlineId = built.wayId;
  }

  let added = 0;
  if (!building.flat) {
    const todo = building.parts.filter((part) => !isMappedPart(ctx, part.item));
    const needGround = building.ground && !isMappedPart(ctx, building.ground.item);
    if (todo.length || needGround) {
      const result = addPartsTo(
        ctx,
        outlineId,
        todo.map((part) => part.item),
        (item) => tagMap.get(item.key) as Tags,
        building.ground && needGround ? building.ground.tags : null,
        building.top,
      );
      if (result) {
        ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
        added = result.described.length;
      }
    }
  }
  const verb = action === 'update' ? 'Updated the building' : 'Added a building';
  const height = building.outline.tags.height ? `, ${building.outline.tags.height} m` : '';
  return {
    id: outlineId,
    text: `${verb}${height}${added ? ` with ${added} part(s)` : ''}${removed ? `, removed ${removed} old part(s)` : ''}.`,
  };
}

export function composeApply(given?: EditorContext | null) {
  const ctx = given || getContext();
  if (!ctx || !compose.open) return;
  // The editor stays live under the panel, so the plan is rebuilt from its current state.
  const plan = composePlan(ctx);
  compose.plan = plan;
  if (!plan.ok) {
    composeRender();
    toast(plan.notes[0] || 'Nothing to apply with these choices.');
    return;
  }
  const messages: any[] = [];
  const before = ctx.graph();
  ctx.batch(() => {
    const ids: any[] = [];
    plan.buildings.forEach((building) => {
      const result = composeExecute(ctx, building);
      if (result.id) ids.push(result.id);
      messages.push(result.text);
    });
    if (ids.length) ctx.select(ids);
  });
  if (ctx.graph() !== before) addChangesetSource(ctx);
  composeClose();
  toast(messages.join(' '));
}

export function composeClose() {
  compose.open = false;
  cancelAnimationFrame(compose.frame);
  compose.frame = 0;
  if (compose.panel) compose.panel.style.display = 'none';
  if (compose.svg) compose.svg.style.display = 'none';
}
