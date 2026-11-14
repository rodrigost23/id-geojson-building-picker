import { CONFIG } from '../config.js';
import { distanceMeters, openRing, segmentMeters } from './local.js';

/**
 * Resolves new vertices against nodes and edges of buildings already in the edit,
 * so coincident vertices become one node and touching buildings stay connected.
 * @param {any} ctx
 * @param {number[][][]} rings
 * @param {{ exclude?: string[], include?: string[] }} [options]
 */
export function createSnapper(ctx, rings, options) {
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
  const segments = [];
  found.forEach((way) => {
    if (skip.has(way.id) || !way.tags || !(way.tags.building || way.tags['building:part'])) return;
    const ids = way.nodes || [];
    ids.forEach((id) => {
      const node = graph.hasEntity(id);
      if (node) nodes.set(id, node.loc);
    });
    for (let i = 0; i < ids.length - 1; i++) {
      const a = nodes.get(ids[i]);
      const b = nodes.get(ids[i + 1]);
      if (a && b) segments.push({ wayId: way.id, a, b });
    }
  });

  const created = [];
  const inserts = [];

  function resolve(loc) {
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

  function insertAction(item) {
    return function (g) {
      item.wayIds.forEach((wayId) => {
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
export function ringNodeIds(snapper, ring) {
  const ids = [];
  openRing(ring).forEach((loc) => {
    const id = snapper.resolve(loc);
    if (ids[ids.length - 1] !== id) ids.push(id);
  });
  if (ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
  return ids.length >= 3 ? ids : null;
}
