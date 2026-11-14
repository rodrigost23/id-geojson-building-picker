import { CONFIG } from '../config.js';
import { distanceMeters, openRing, segmentMeters } from './local.js';
import type { Candidate, EditorContext, OsmGraph, Point, Ring, Snapper } from '../types.js';

/**
 * Resolves new vertices against nodes and edges of buildings already in the edit,
 * so coincident vertices become one node and touching buildings stay connected.
 */
export function createSnapper(ctx: EditorContext, rings: Ring[], options?: { exclude?: string[]; include?: string[] }): Snapper {
  const iD = (ctx && ctx.lib) || window.iD;
  const opts = options || {};
  const skip = new Set(opts.exclude || []);
  const graph = ctx.graph();
  const points = rings.flat();
  const pad = 0.00003;
  const lons = points.map((point) => point[0]);
  const lats = points.map((point) => point[1]);
  const extent = new iD.geoExtent(
    [Math.min(...lons) - pad, Math.min(...lats) - pad],
    [Math.max(...lons) + pad, Math.max(...lats) + pad],
  );
  const found = new Map();
  ctx.history().intersects(extent).forEach((entity) => {
    if (entity.type === 'way') found.set(entity.id, entity);
  });
  (opts.include || []).forEach((id) => {
    const way = graph.hasEntity(id);
    if (way) found.set(id, way);
  });

  const nodes = new Map();
  const segments: any[] = [];
  found.forEach((way) => {
    if (skip.has(way.id) || !way.tags || !(way.tags.building || way.tags['building:part'])) return;
    const ids = way.nodes || [];
    ids.forEach((id: string) => {
      const node = graph.hasEntity(id);
      if (node) nodes.set(id, node.loc);
    });
    for (let i = 0; i < ids.length - 1; i++) {
      const a = nodes.get(ids[i]);
      const b = nodes.get(ids[i + 1]);
      if (a && b) segments.push({ wayId: way.id, a, b });
    }
  });

  const created: any[] = [];
  const inserts: any[] = [];

  function resolve(loc: Point) {
    for (const [id, at] of nodes) {
      if (distanceMeters(at, loc) < CONFIG.snapMeters) return id;
    }
    for (const item of created) {
      if (distanceMeters(item.loc, loc) < CONFIG.snapMeters) return item.node.id;
    }
    const node = new iD.osmNode({ loc });
    created.push({ node, loc });
    const wayIds = [
      ...new Set(
        segments.filter((s) => segmentMeters(loc, s.a, s.b) < CONFIG.snapEdgeMeters).map((s) => s.wayId),
      ),
    ];
    if (wayIds.length) inserts.push({ loc, id: node.id, wayIds });
    return node.id;
  }

  function insertAction(item: { id: string; loc: Point; wayIds: string[] }) {
    return function (g: OsmGraph) {
      item.wayIds.forEach((wayId: string) => {
        const way = g.hasEntity(wayId);
        if (!way || way.nodes.includes(item.id)) return;
        let best = -1;
        let bestDistance = Infinity;
        for (let i = 0; i < way.nodes.length - 1; i++) {
          const a = g.hasEntity(way.nodes[i]);
          const b = g.hasEntity(way.nodes[i + 1]);
          if (!a || !b) continue;
          const distance = segmentMeters(item.loc, a.loc, b.loc);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = i;
          }
        }
        if (best < 0 || bestDistance >= CONFIG.snapEdgeMeters * 2) return;
        const list = way.nodes.slice();
        list.splice(best + 1, 0, item.id);
        g = g.replace(way.update({ nodes: list }));
      });
      return g;
    };
  }

  return {
    resolve,
    nodeActions: () => created.map((item) => iD.actionAddEntity(item.node)),
    insertActions: () => inserts.map(insertAction),
  };
}

/** Node ids for a ring, without repeats, or null when fewer than three remain. */
export function ringNodeIds(snapper: Snapper, ring: Ring): string[] | null {
  const ids: any[] = [];
  openRing(ring).forEach((loc) => {
    const id = snapper.resolve(loc);
    if (ids[ids.length - 1] !== id) ids.push(id);
  });
  if (ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
  return ids.length >= 3 ? ids : null;
}
