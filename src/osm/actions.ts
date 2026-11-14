import { CONFIG } from '../config.js';
import { describe } from '../data/candidates.js';
import { distanceMeters, openRing } from '../geometry/local.js';
import { createSnapper, ringNodeIds } from '../geometry/snapper.js';
import { fillMissing } from './address-tags.js';
import { heightValue } from './tags.js';
import type { Candidate, EditorContext, OsmEntity, OsmGraph, ReplaceSource, Shape, Snapper, Tags } from '../types.js';

/**
 * @param [shared] A snapper shared by several ways. The caller then adds its node and insert actions.
 */
export function newBuildingActions(ctx: EditorContext, candidate: Shape, tags: Tags, shared?: Snapper) {
  const iD = (ctx && ctx.lib) || window.iD;
  const snapper = shared || createSnapper(ctx, [candidate.ring]);
  const ids = ringNodeIds(snapper, candidate.ring);
  if (!ids) return null;
  const way = new iD.osmWay({ nodes: ids.concat(ids[0]), tags });
  return {
    actions: shared
      ? [iD.actionAddEntity(way)]
      : [...snapper.nodeActions(), iD.actionAddEntity(way), ...snapper.insertActions()],
    wayId: way.id,
  };
}

/**
 * Replaces the outline of an existing way while keeping its id, tags and nodes
 * that already match the new outline, so shared vertices stay connected.
 */
export function replaceGeometryAction(ctx: EditorContext, existing: OsmEntity, candidate: ReplaceSource, skipHeight?: boolean, shared?: Snapper | null, ignore: string[] = []) {
  const open = openRing(candidate.ring);
  if (open.length < 3) return null;

  const graph = ctx.graph();
  const snapper = shared || createSnapper(ctx, [candidate.ring], { exclude: [existing.id, ...ignore] });
  const oldNodes: any[] = [];
  const seen = new Set();
  graph.childNodes(existing).forEach((node: OsmEntity) => {
    if (!seen.has(node.id)) {
      seen.add(node.id);
      oldNodes.push(node);
    }
  });

  const reused = new Set();
  const moves = new Map();
  const nodeIds: any[] = [];
  open.forEach((loc) => {
    const match = oldNodes.find(
      (node) => !reused.has(node.id) && distanceMeters(node.loc, loc) < CONFIG.reuseNodeMeters,
    );
    let id;
    if (match) {
      reused.add(match.id);
      id = match.id;
      if (!match.hasInterestingTags() && distanceMeters(match.loc, loc) > 0.01) moves.set(match.id, loc);
    } else {
      id = snapper.resolve(loc);
    }
    if (nodeIds[nodeIds.length - 1] !== id) nodeIds.push(id);
  });
  if (nodeIds.length > 1 && nodeIds[0] === nodeIds[nodeIds.length - 1]) nodeIds.pop();
  if (nodeIds.length < 3) return null;

  const height = heightValue(candidate.props);

  return function (g: OsmGraph) {
    if (!shared) snapper.nodeActions().forEach((action) => (g = action(g)));
    moves.forEach((loc, id) => {
      const node = g.hasEntity(id);
      if (node) g = g.replace(node.move(loc));
    });
    let way = g.entity(existing.id);
    const tags = { ...way.tags };
    if (height && !tags.height && !skipHeight) tags.height = height;
    const fill = candidate.fill ? fillMissing(tags, candidate.fill).tags : tags;
    g = g.replace(way.update({ nodes: nodeIds.concat(nodeIds[0]), tags: fill }));
    if (!shared) snapper.insertActions().forEach((action) => (g = action(g)));
    oldNodes.forEach((node) => {
      if (nodeIds.includes(node.id)) return;
      const current = g.hasEntity(node.id);
      if (
        current &&
        g.parentWays(current).length === 0 &&
        g.parentRelations(current).length === 0 &&
        !current.hasInterestingTags()
      ) {
        g = g.remove(current);
      }
    });
    return g;
  };
}

export function raiseOutlineHeight(wayId: string, top: number) {
  return function (g: OsmGraph) {
    const way = g.hasEntity(wayId);
    if (!way) return g;
    const current = Number(way.tags.height);
    if (Number.isFinite(current) && current >= top) return g;
    const height = String(Math.round(top * 10) / 10);
    return g.replace(way.update({ tags: { ...way.tags, height } }));
  };
}

/**
 * Adds footprints as building:part ways of an outline already in the edit, in one
 * action. Vertices are snapped to nodes and edges that exist, so nothing is duplicated.
 */
export function addPartsTo(ctx: EditorContext, outlineId: string, items: Candidate[], tagsFor: (item: Candidate) => Tags, groundTags: Tags | null, top: number) {
  const iD = (ctx && ctx.lib) || window.iD;
  const outline = ctx.graph().entity(outlineId);
  const rings = items.length
    ? items.map((item) => item.ring)
    : [ctx.graph().childNodes(outline).map((node: OsmEntity) => node.loc)];
  const snapper = createSnapper(ctx, rings, { include: [outlineId] });
  const wayActions = [];
  const described = [];
  let ground = null;
  if (groundTags) {
    ground = new iD.osmWay({ nodes: outline.nodes.slice(), tags: groundTags });
    wayActions.push(iD.actionAddEntity(ground));
    described.push('ground');
  }
  items.forEach((item) => {
    const built = newBuildingActions(ctx, item, tagsFor(item), snapper);
    if (!built) return;
    wayActions.push(...built.actions);
    described.push(describe(item));
  });
  if (!wayActions.length) return null;
  const actions = [...snapper.nodeActions(), ...wayActions, ...snapper.insertActions()];
  if (ground) {
    // Nodes inserted into the outline by edge snapping must be on the ground part too.
    actions.push((g: OsmGraph) => {
      const current = g.hasEntity(outlineId);
      const part = g.hasEntity(ground.id);
      return current && part ? g.replace(part.update({ nodes: current.nodes.slice() })) : g;
    });
  }
  if (CONFIG.outlineHeight === 'max' && top > 0) actions.push(raiseOutlineHeight(outlineId, top));
  return { actions, described };
}
