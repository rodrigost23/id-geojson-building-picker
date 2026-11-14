import { createSnapper } from '../geometry/snapper.js';
import { newBuildingActions, replaceGeometryAction } from './actions.js';
import { fillMissing } from './address-tags.js';
import { hasPartsInside, isMappedPart, partsInside } from './existing.js';
import type { EditorContext, OsmEntity, OsmGraph, RelationMember } from '../types.js';
import type { BuildingPlan } from '../compose/types.js';

/**
 * A new building whose outline has holes: the outer way and an inner way for each hole,
 * with the building tags on a multipolygon relation. The ground part, when there is one,
 * is a second relation on the same ways, so a hole passes through every layer. Parts are
 * plain ways that snap to the same nodes.
 */
export function createMultipolygonBuilding(ctx: EditorContext, building: BuildingPlan) {
  const iD = (ctx && ctx.lib) || window.iD;
  const holes = building.outline.holes;
  const parts = building.flat ? [] : building.parts;
  const snapper = createSnapper(ctx, [building.outline.ring, ...holes, ...parts.map((part) => part.ring)]);
  const outer = newBuildingActions(ctx, { ring: building.outline.ring }, {}, snapper);
  const builtInners = holes.map((ring) => newBuildingActions(ctx, { ring }, {}, snapper));
  const inners = builtInners.filter((inner): inner is NonNullable<typeof inner> => inner !== null);
  if (!outer || inners.length !== builtInners.length) return null;
  const members = [
    { id: outer.wayId, type: 'way', role: 'outer' },
    ...inners.map((inner) => ({ id: inner.wayId, type: 'way', role: 'inner' })),
  ];
  const relation = new iD.osmRelation({ tags: { type: 'multipolygon', ...building.outline.tags }, members });
  const actions = [...outer.actions, ...inners.flatMap((inner) => inner.actions), iD.actionAddEntity(relation)];
  let added = 0;
  if (building.ground && !building.flat) {
    const ground = new iD.osmRelation({ tags: { type: 'multipolygon', ...building.ground.tags }, members });
    actions.push(iD.actionAddEntity(ground));
    added++;
  }
  parts.forEach((part) => {
    const built = newBuildingActions(ctx, { ring: part.ring }, part.tags, snapper);
    if (!built) return;
    actions.push(...built.actions);
    added++;
  });
  ctx.perform(...snapper.nodeActions(), ...actions, ...snapper.insertActions(), 'Add building with a hole from Rio buildings service');
  return { id: relation.id, parts: added };
}

/**
 * An existing building takes an outline with holes. Its outer way is kept (same id and
 * nodes where they still match) and the building tags move to a multipolygon relation,
 * which is the existing relation when the building already was one. Old inner ways are
 * replaced by the new ones. A ground part is added as a relation on the same ways.
 */
export function updateMultipolygonBuilding(ctx: EditorContext, building: BuildingPlan) {
  const iD = (ctx && ctx.lib) || window.iD;
  const existing = building.existing;
  if (!existing) return null;
  const before = ctx.graph();
  const outerId = existing.way.id;
  const relationId = existing.relation ? existing.relation.id : null;
  const outerWay = before.entity(outerId);
  const oldRelation = relationId ? before.entity(relationId) : null;
  const oldInners = oldRelation ? oldRelation.members.filter((m: RelationMember) => m.type === 'way' && m.role === 'inner').map((m: RelationMember) => m.id) : [];
  const olds = existing.removeParts ? partsInside(ctx, outerWay) : [];
  const oldGrounds = existing.removeParts
    ? before.parentRelations(outerWay).filter((r: OsmEntity) => r.id !== relationId && r.tags && r.tags['building:part'])
    : [];

  const replace = replaceGeometryAction(ctx, outerWay, { ring: building.outline.ring, props: {} }, true, null, [
    ...olds.map((part) => part.id),
    ...oldInners,
  ]);
  if (!replace) return null;
  ctx.perform(
    replace,
    ...oldGrounds.map((r: OsmEntity) => iD.actionDeleteRelation(r.id)),
    ...olds.map((part) => iD.actionDeleteWay(part.id)),
    ...oldInners.filter((id: string) => ctx.graph().hasEntity(id)).map((id: string) => iD.actionDeleteWay(id)),
    'Update building outline from Rio buildings service',
  );

  const holes = building.outline.holes;
  const parts = building.flat ? [] : building.parts.filter((part) => !isMappedPart(ctx, part.item));
  const snapper = createSnapper(ctx, [...holes, ...parts.map((part) => part.ring)], { include: [outerId] });
  const builtInners = holes.map((ring) => newBuildingActions(ctx, { ring }, {}, snapper));
  const inners = builtInners.filter((inner): inner is NonNullable<typeof inner> => inner !== null);
  if (inners.length !== builtInners.length) return null;
  const members = [
    { id: outerId, type: 'way', role: 'outer' },
    ...inners.map((inner) => ({ id: inner.wayId, type: 'way', role: 'inner' })),
  ];
  const current = ctx.graph();
  const baseTags = oldRelation ? current.entity(relationId).tags : current.entity(outerId).tags;
  const tags = { ...baseTags };
  const wanted = building.outline.tags;
  if (wanted.height) {
    const height = Number(tags.height);
    if (building.flat || !Number.isFinite(height) || height < Number(wanted.height)) tags.height = wanted.height;
  }
  Object.assign(tags, fillMissing(tags, wanted).tags, { type: 'multipolygon' });

  const actions = [...inners.flatMap((inner) => inner.actions)];
  let relation = oldRelation;
  if (oldRelation) {
    actions.push((g: OsmGraph) => g.replace(g.entity(relationId).update({ members, tags })));
  } else {
    relation = new iD.osmRelation({ tags, members });
    actions.push(iD.actionAddEntity(relation));
    actions.push((g: OsmGraph) => g.replace(g.entity(outerId).update({ tags: {} })));
  }
  const hasGround = current.parentRelations(current.entity(outerId)).some((r: OsmEntity) => r.tags && r.tags['building:part']);
  let added = 0;
  if (building.ground && !building.flat && !hasGround && !hasPartsInside(ctx, current.entity(outerId), building.outline.ring)) {
    actions.push(iD.actionAddEntity(new iD.osmRelation({ tags: { type: 'multipolygon', ...building.ground.tags }, members })));
    added++;
  }
  parts.forEach((part) => {
    const built = newBuildingActions(ctx, { ring: part.ring }, part.tags, snapper);
    if (!built) return;
    actions.push(...built.actions);
    added++;
  });
  ctx.perform(...snapper.nodeActions(), ...actions, ...snapper.insertActions(), 'Set building tags from Rio buildings service');
  const height = tags.height ? `, ${tags.height} m` : '';
  return {
    id: relation.id,
    text: `Updated the building with ${holes.length} hole(s)${height}${added ? ` and ${added} part(s)` : ''}${olds.length ? `, removed ${olds.length} old part(s)` : ''}.`,
  };
}
