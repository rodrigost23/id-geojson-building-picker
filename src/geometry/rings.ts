import { CONFIG } from '../config.js';
import { closedRing, distanceMeters, openRing, ringArea, ringContains, segmentDistance, toLocal } from './local.js';
import type { Candidate, Point, Ring } from '../types.js';

/** A directed edge between two vertex ids of a shared vertex table. */
type Edge = [number, number];

const keyOf = ([u, v]: Edge) => (u < v ? `${u}-${v}` : `${v}-${u}`);

/**
 * Two rings on the same set of vertices: vertices of one that lie on an edge of the
 * other become vertices of that edge, and vertices within tolerance become one.
 */
export function alignRings(firstRing: Ring, secondRing: Ring) {
  const tolerance = 0.1;
  const origin = firstRing[0];
  const xy = (p: Point) => toLocal(origin, p);
  const counterClockwise = (ring: Ring) => {
    const local = ring.map(xy);
    let sum = 0;
    for (let i = 0, j = local.length - 1; i < local.length; j = i++) {
      sum += local[j][0] * local[i][1] - local[i][0] * local[j][1];
    }
    return sum < 0 ? ring.slice().reverse() : ring;
  };
  const first = counterClockwise(openRing(firstRing));
  const second = counterClockwise(openRing(secondRing));
  if (first.length < 3 || second.length < 3) return null;
  const withInserts = (ring: Ring, others: Ring) => {
    const out: Point[] = [];
    ring.forEach((p, i: number) => {
      out.push(p);
      const q = ring[(i + 1) % ring.length];
      out.push(
        ...others
          .filter(
            (o) =>
              distanceMeters(o, p) > tolerance &&
              distanceMeters(o, q) > tolerance &&
              segmentDistance(xy(o), xy(p), xy(q)) < tolerance,
          )
          .sort((a, b) => distanceMeters(a, p) - distanceMeters(b, p)),
      );
    });
    return out;
  };
  const table: Point[] = [];
  const idOf = (p: Point) => {
    let index = table.findIndex((known) => distanceMeters(known, p) < tolerance);
    if (index < 0) index = table.push(p) - 1;
    return index;
  };
  const firstIds = withInserts(first, second).map(idOf);
  const secondIds = withInserts(second, first).map(idOf);
  const edgesOf = (ids: number[]) =>
    ids.map((v, i): Edge => [v, ids[(i + 1) % ids.length]]).filter(([u, v]) => u !== v);
  const firstEdges = edgesOf(firstIds);
  const secondEdges = edgesOf(secondIds);
  return {
    table,
    keyOf,
    first: { open: first, edges: firstEdges, keys: new Set(firstEdges.map(keyOf)) },
    second: { open: second, edges: secondEdges, keys: new Set(secondEdges.map(keyOf)) },
  };
}

/** The directed edges as one closed ring of vertices, or null when they make several rings. */
export function chainEdges(edges: Edge[], table: Point[]): Ring | null {
  if (!edges.length) return null;
  const next = new Map<number, number>();
  for (const [u, v] of edges) {
    if (next.has(u)) return null;
    next.set(u, v);
  }
  const ids = [edges[0][0]];
  for (let id = next.get(ids[0]); id !== undefined && id !== ids[0]; id = next.get(id)) {
    if (ids.length > edges.length) return null;
    ids.push(id);
  }
  return ids.length === edges.length && ids.length >= 3 ? ids.map((id) => table[id]) : null;
}

/**
 * The footprint without the part that stands against its edge, as one ring. The part
 * has to share a stretch of boundary with the footprint: a part in the middle would
 * leave a hole, and one across it would leave two pieces, so those return null.
 */
export function ringDifference(baseRing: Ring, partRing: Ring) {
  const aligned = alignRings(baseRing, partRing);
  if (!aligned) return null;
  const { table, keyOf, first: base, second: part } = aligned;
  if (!base.edges.some((edge) => part.keys.has(keyOf(edge)))) return null;
  const innerPart = part.edges.filter((edge) => !base.keys.has(keyOf(edge)));
  const inside = innerPart.every(([u, v]) =>
    ringContains(base.open, [(table[u][0] + table[v][0]) / 2, (table[u][1] + table[v][1]) / 2]),
  );
  if (!inside) return null;
  const ring = chainEdges(
    [...base.edges.filter((edge) => !part.keys.has(keyOf(edge))), ...innerPart.map(([u, v]): Edge => [v, u])],
    table,
  );
  const expected = ringArea(baseRing) - ringArea(partRing);
  return ring && Math.abs(ringArea(ring) - expected) <= 0.1 * ringArea(baseRing) ? ring : null;
}

/**
 * The outline around two footprints that share a wall. Footprints that overlap or only
 * touch at a point return null.
 */
export function ringUnion(firstRing: Ring, secondRing: Ring) {
  const aligned = alignRings(firstRing, secondRing);
  if (!aligned) return null;
  const { table, keyOf, first, second } = aligned;
  if (!first.edges.some((edge) => second.keys.has(keyOf(edge)))) return null;
  const ring = chainEdges(
    [
      ...first.edges.filter((edge) => !second.keys.has(keyOf(edge))),
      ...second.edges.filter((edge) => !first.keys.has(keyOf(edge))),
    ],
    table,
  );
  const expected = ringArea(firstRing) + ringArea(secondRing);
  return ring && Math.abs(ringArea(ring) - expected) <= 0.05 * expected ? ring : null;
}

/**
 * The outline around several footprints that share walls, with the empty space they
 * enclose (a courtyard) as holes. Walls shared by two footprints cancel, and what is left
 * of the edges makes the outer ring and the rings of the holes. Null when the footprints
 * overlap, are not all joined by a wall, or touch only at a point.
 */
export function unionShape(items: Candidate[]) {
  if (items.length < 2) return null;
  const tolerance = 0.1;
  const origin = items[0].ring[0];
  const xy = (p: Point) => toLocal(origin, p);
  const turn = (ring: Ring) => ring.reduce((sum: number, p, i: number) => {
    const a = xy(ring[(i + ring.length - 1) % ring.length]);
    const b = xy(p);
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0);
  const rings = items.map((item) => {
    const open = openRing(item.ring);
    return turn(open) < 0 ? open.slice().reverse() : open;
  });
  if (rings.some((ring) => ring.length < 3)) return null;
  const table: Point[] = [];
  const idOf = (p: Point) => {
    let index = table.findIndex((known) => distanceMeters(known, p) < tolerance);
    if (index < 0) index = table.push(p) - 1;
    return index;
  };
  const ids = rings.map((ring, which) => {
    const others = rings.filter((_, other) => other !== which).flat();
    const out: Point[] = [];
    ring.forEach((p, i) => {
      out.push(p);
      const q = ring[(i + 1) % ring.length];
      out.push(
        ...others
          .filter(
            (o) =>
              distanceMeters(o, p) > tolerance &&
              distanceMeters(o, q) > tolerance &&
              segmentDistance(xy(o), xy(p), xy(q)) < tolerance,
          )
          .sort((a, b) => distanceMeters(a, p) - distanceMeters(b, p)),
      );
    });
    return out.map(idOf);
  });
  const byKey = new Map<string, { edge: Edge; which: number }[]>();
  ids.forEach((list, which) => {
    list
      .map((v, i): Edge => [v, list[(i + 1) % list.length]])
      .filter(([u, v]) => u !== v)
      .forEach((edge) => {
        const key = keyOf(edge);
        byKey.set(key, [...(byKey.get(key) || []), { edge, which }]);
      });
  });
  const joined = new Map(items.map((_, i) => [i, i]));
  const find = (i: number): number => (joined.get(i) === i ? i : find(joined.get(i) as number));
  const kept: Edge[] = [];
  for (const list of byKey.values()) {
    if (list.length === 1) kept.push(list[0].edge);
    else if (list.length === 2 && list[0].edge[0] === list[1].edge[1] && list[0].edge[1] === list[1].edge[0]) {
      joined.set(find(list[0].which), find(list[1].which));
    } else return null;
  }
  if (new Set(items.map((_, i) => find(i))).size !== 1) return null;
  const next = new Map<number, number>();
  for (const [u, v] of kept) {
    if (next.has(u)) return null;
    next.set(u, v);
  }
  const loops: Ring[] = [];
  const seen = new Set<number>();
  for (const [start] of next) {
    if (seen.has(start)) continue;
    const loop: number[] = [];
    let id: number | undefined = start;
    while (id !== undefined && !seen.has(id)) {
      seen.add(id);
      loop.push(id);
      id = next.get(id);
    }
    if (id !== start || loop.length < 3) return null;
    loops.push(loop.map((vertex) => table[vertex]));
  }
  const outers = loops.filter((loop) => turn(loop) > 0);
  const inners = loops.filter((loop) => turn(loop) < 0);
  if (outers.length !== 1 || outers.length + inners.length !== loops.length) return null;
  const total = items.reduce((sum, item) => sum + ringArea(item.ring), 0);
  const covered = ringArea(outers[0]) - inners.reduce((sum, loop) => sum + ringArea(loop), 0);
  if (Math.abs(covered - total) > 0.05 * total) return null;
  return {
    ring: closedRing(outers[0]),
    holes: inners.filter((loop) => ringArea(loop) >= CONFIG.minHoleArea).map(closedRing),
  };
}

/** One ring around footprints that share walls, in whatever order they touch. */
export function unionAll(items: Candidate[]) {
  if (!items.length) return null;
  let ring = items[0].ring;
  const rest = items.slice(1);
  while (rest.length) {
    const index = rest.findIndex((item) => ringUnion(ring, item.ring));
    if (index < 0) return null;
    ring = ringUnion(ring, rest[index].ring) as Ring;
    rest.splice(index, 1);
  }
  return ring;
}
