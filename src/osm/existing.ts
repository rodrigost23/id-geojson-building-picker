import { interiorShare, overlappingParts, representativePoints, shareInside } from '../data/candidates.js';
import { ringArea, ringBounds, ringContains } from '../geometry/local.js';
import type { Candidate, Classification, EditorContext, FoundBuilding, OsmEntity, Point, Ring, Shape, Tags } from '../types.js';

/**
 * @param target One point, or a list of points tried in order.
 */
export function findExistingWay(ctx: EditorContext, target: Point | Point[], predicate: (tags: Tags) => boolean, ringTest?: (ring: Ring) => boolean): FoundBuilding | null {
  const iD = (ctx && ctx.lib) || window.iD;
  const points: Point[] = typeof target[0] === 'number' ? [target as Point] : (target as Point[]);
  const graph = ctx.graph();
  const pad = 0.000001;
  for (const point of points) {
    const extent = new iD.geoExtent(
      [point[0] - pad, point[1] - pad],
      [point[0] + pad, point[1] + pad],
    );
    const ways = ctx
      .history()
      .intersects(extent)
      .filter((e) => e.type === 'way' && e.tags && e.isClosed() && predicate(e.tags));
    for (const way of ways) {
      try {
        const ring = graph.childNodes(way).map((n: OsmEntity) => n.loc);
        if (ring.length >= 4 && ringContains(ring, point) && (!ringTest || ringTest(ring))) {
          return { way, ring };
        }
      } catch (err) {
        console.warn('[building-picker] skipped way with missing nodes', way.id);
      }
    }
  }
  return null;
}

/** A building mapped as a multipolygon relation with one outer way, found by a point inside its outer ring. */
export function findExistingRelation(ctx: EditorContext, target: Point | Point[]): FoundBuilding | null {
  const iD = (ctx && ctx.lib) || window.iD;
  const points: Point[] = typeof target[0] === 'number' ? [target as Point] : (target as Point[]);
  const graph = ctx.graph();
  const pad = 0.000001;
  for (const point of points) {
    const extent = new iD.geoExtent([point[0] - pad, point[1] - pad], [point[0] + pad, point[1] + pad]);
    const relations = ctx
      .history()
      .intersects(extent)
      .filter((e) => e.type === 'relation' && e.tags && e.tags.type === 'multipolygon' && e.tags.building && e.tags.building !== 'no');
    for (const relation of relations) {
      const outers = (relation.members || []).filter((m: { type: string; role: string }) => m.type === 'way' && m.role === 'outer');
      if (outers.length !== 1) continue;
      const way = graph.hasEntity(outers[0].id);
      if (!way || !way.isClosed()) continue;
      try {
        const ring = graph.childNodes(way).map((n: OsmEntity) => n.loc);
        if (ring.length >= 4 && ringContains(ring, point)) return { way, ring, relation };
      } catch (err) {
        console.warn('[building-picker] skipped relation with missing nodes', relation.id);
      }
    }
  }
  return null;
}

export function findExistingBuilding(ctx: EditorContext, target: Point | Point[]) {
  return findExistingWay(ctx, target, (tags) => Boolean(tags.building) && tags.building !== 'no');
}

/**
 * Overlapping footprints that are not yet mapped as a building part in the edit.
 */
export function pendingParts(ctx: EditorContext, primary: Candidate, candidates: Candidate[]) {
  return overlappingParts(primary, candidates).filter((part) => !isMappedPart(ctx, part));
}

/** The building parts mapped inside an existing building outline. */
export function partsInside(ctx: EditorContext, outline: OsmEntity) {
  const graph = ctx.graph();
  const iD = (ctx && ctx.lib) || window.iD;
  const ring = graph.childNodes(outline).map((node: OsmEntity) => node.loc);
  const bounds = ringBounds(ring);
  const extent = new iD.geoExtent([bounds[0], bounds[1]], [bounds[2], bounds[3]]);
  return ctx.history().intersects(extent).filter((entity) => {
    if (entity.type !== 'way' || entity.id === outline.id || !entity.tags || !entity.tags['building:part']) return false;
    try {
      const partRing = graph.childNodes(entity).map((node: OsmEntity) => node.loc);
      return partRing.length >= 4 && insideRing({ ring: partRing }, ring);
    } catch (error) {
      return false;
    }
  });
}

export function isMappedPart(ctx: EditorContext, candidate: Candidate) {
  return Boolean(
    findExistingWay(
      ctx,
      representativePoints(candidate, candidate.ring[0]),
      (tags) => Boolean(tags['building:part']),
      (ring) => {
        const ratio = candidate.area / ringArea(ring);
        return ratio >= 0.5 && ratio <= 2;
      },
    ),
  );
}

export function insideRing(candidate: Shape, ring: Ring) {
  const outer = { ring };
  return shareInside(candidate, outer) >= 0.8 || interiorShare(candidate, outer) >= 0.5;
}

/**
 * What a click on this footprint does with the buildings already in the edit.
 * update: an existing outline has the same shape. container: the footprint lies
 * inside a bigger building and becomes a part of it. create: a new building.
 */
export function classify(ctx: EditorContext, loc: Point, primary: Candidate, forceNew: boolean, withRelations = false): Classification {
  if (forceNew) return { kind: 'create' };
  const points = representativePoints(primary, loc);
  const found = findExistingBuilding(ctx, points) || (withRelations ? findExistingRelation(ctx, points) : null);
  if (!found) return { kind: 'create' };
  const result = classifyFound(primary, found);
  return found.relation && result.outline ? { ...result, relation: found.relation } : result;
}

export function classifyFound(primary: Candidate, found: FoundBuilding): Classification {
  // A building that only touches the footprint at a corner is another building.
  const existing = { ring: found.ring };
  if (!insideRing(primary, found.ring) && !insideRing(existing, primary.ring)) return { kind: 'create' };
  const ratio = primary.area / ringArea(found.ring);
  if (ratio >= 0.8 && ratio <= 1.25) return { kind: 'update', outline: found.way };
  if (ratio < 0.8 && insideRing(primary, found.ring)) {
    return { kind: 'container', outline: found.way, ring: found.ring };
  }
  // A much smaller building inside the footprint is another building: this one is new.
  if (ratio > 3 && insideRing({ ring: found.ring }, primary.ring)) return { kind: 'create', inside: found.way };
  return { kind: 'conflict', outline: found.way };
}

export function hasPartsInside(ctx: EditorContext, outline: OsmEntity, ring: Ring) {
  const iD = (ctx && ctx.lib) || window.iD;
  const graph = ctx.graph();
  const bounds = ringBounds(ring);
  const extent = new iD.geoExtent([bounds[0], bounds[1]], [bounds[2], bounds[3]]);
  return ctx.history().intersects(extent).some((entity) => {
    if (entity.type !== 'way' || !entity.tags || !entity.tags['building:part']) return false;
    try {
      const partRing = graph.childNodes(entity).map((node: OsmEntity) => node.loc);
      // Only a part that covers most of the outline counts as its ground part;
      // small towers already mapped inside it do not.
      return (
        partRing.length >= 4 &&
        !entity.tags.min_height &&
        insideRing({ ring: partRing }, ring) &&
        ringArea(partRing) >= 0.5 * ringArea(ring)
      );
    } catch (err) {
      return false;
    }
  });
}
