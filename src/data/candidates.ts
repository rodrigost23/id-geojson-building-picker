import { CONFIG } from '../config.js';
import { addressOf } from './addresses.js';
import { boundsOverlap, distanceToRing, ringContains } from '../geometry/local.js';
import { buildTags, heightValue, priorityOf } from '../osm/tags.js';
import type { Candidate, Point, Shape, Tags } from '../types.js';

/** Recomputes distances to a point and sorts the nearest, highest priority first. */
export function rankCandidates(candidates: Candidate[], loc: Point) {
  return candidates
    .map((c) => ({ ...c, distance: ringContains(c.ring, loc) ? 0 : distanceToRing(c.ring, loc) }))
    .sort(
      (a, b) =>
        a.distance - b.distance || priorityOf(a.code) - priorityOf(b.code) || b.area - a.area,
    );
}

export function shareInside(inner: Shape, outer: Shape) {
  const open = inner.ring.slice(0, -1);
  if (!open.length) return 0;
  const edgeToleranceMeters = 0.3;
  const inside = open.filter(
    (p) => ringContains(outer.ring, p) || distanceToRing(outer.ring, p) < edgeToleranceMeters,
  );
  return inside.length / open.length;
}

/** Share of interior sample points of inner that fall inside outer. */
export function interiorShare(inner: Shape, outer: Shape) {
  const open = inner.ring.slice(0, -1);
  if (!open.length) return 0;
  const cx = open.reduce((sum, p) => sum + p[0], 0) / open.length;
  const cy = open.reduce((sum, p) => sum + p[1], 0) / open.length;
  const samples = [[cx, cy], ...open.map((p) => [p[0] + (cx - p[0]) * 0.2, p[1] + (cy - p[1]) * 0.2])]
    .filter((p) => ringContains(inner.ring, p));
  if (!samples.length) return 0;
  return samples.filter((p) => ringContains(outer.ring, p)).length / samples.length;
}

export function heightOf(candidate: Candidate) {
  const raw = Number(candidate.props[CONFIG.heightProperty]);
  return Number.isFinite(raw) ? raw : 0;
}

/**
 * A low, large footprint that holds much taller and smaller footprints is
 * a base or lot outline, not the building itself.
 */
export function isBase(candidate: Candidate, candidates: Candidate[]) {
  const [minGain, minAreaRatio, minBodies] = CONFIG.baseDetection;
  const taller = candidates.filter(
    (other) =>
      other.key !== candidate.key &&
      shareInside(other, candidate) >= 0.8 &&
      heightOf(other) >= heightOf(candidate) + minGain &&
      candidate.area >= other.area * minAreaRatio,
  );
  const separate = taller.filter(
    (one) =>
      !candidates.some(
        (other) =>
          other.key !== candidate.key &&
          other.key !== one.key &&
          heightOf(other) < heightOf(one) - 0.05 &&
          shareInside(one, other) >= 0.8,
      ),
  );
  if (separate.length >= minBodies) return true;
  // A single much taller body that stands on a low footprint several times its size
  // is a tower on a podium or roof, so the low footprint is not the building either.
  return (
    separate.length >= 1 &&
    separate.every((one) => candidate.area >= one.area * CONFIG.singleBodyAreaRatio)
  );
}

/**
 * For each footprint that is not a body, the body it stands on: the one it lies in most, the
 * smaller on a tie, or the one within the attach distance of its edge.
 * @returns part key to body
 */
export function ownersOf(bodies: Candidate[], items: Candidate[]) {
  const owner = new Map();
  items
    .filter((item) => !bodies.some((body) => body.key === item.key))
    .forEach((part) => {
      let best: any = null;
      let score = 0;
      bodies.forEach((body) => {
        const share = Math.max(interiorShare(part, body), shareInside(part, body) * 0.9);
        // On a tie the smaller body is the one the part stands on.
        if (share > score || (share === score && best && body.area < best.area)) {
          score = share;
          best = body;
        }
      });
      if (!best || score < 0.3) {
        const near = part.ring.slice(0, -1);
        const closest = bodies
          .map((body) => ({ body, gap: Math.min(...near.map((p) => distanceToRing(body.ring, p))) }))
          .sort((a, b) => a.gap - b.gap)[0];
        if (closest && closest.gap <= CONFIG.attachMeters) best = closest.body;
      }
      if (best) owner.set(part.key, best);
    });
  return owner;
}

/**
 * A low base with towers or other bodies standing on it is one building. Clicking the base or
 * any of the pieces on it gives the base and everything on it that is mapped by default.
 */
export function baseFamily(footprint: Candidate, candidates: Candidate[]) {
  const bodies = candidates.filter((c) => CONFIG.baseCodes.includes(c.code));
  if (!bodies.length) return null;
  const rest = candidates.filter((c) => !bodies.some((body) => body.key === c.key));
  const owner = ownersOf(bodies, rest);
  const base = bodies.find((body) => body.key === footprint.key) || owner.get(footprint.key);
  if (!base || !isBase(base, candidates)) return null;
  const tiers = rest.filter((c) => owner.get(c.key) && owner.get(c.key).key === base.key && partUse(c.code) === 'default');
  return tiers.length ? { primary: base, tiers } : null;
}

export function choosePrimary(pool: Candidate[], all: Candidate[]) {
  const picked = pool.find((c) => !isBase(c, all)) || pool[0];
  const family = CONFIG.skipBases && picked ? baseFamily(picked, all) : null;
  return family ? family.primary : picked;
}

export function overlappingParts(primary: Candidate, candidates: Candidate[]) {
  if (CONFIG.skipBases) {
    const family = baseFamily(primary, candidates);
    if (family && family.primary.key === primary.key) return family.tiers;
  }
  if (CONFIG.skipBases && isBase(primary, candidates)) return [];
  return candidates.filter(
    (c) =>
      c.key !== primary.key &&
      boundsOverlap(c.bounds, primary.bounds) &&
      (interiorShare(c, primary) >= 0.5 || interiorShare(primary, c) >= 0.5) &&
      !(CONFIG.skipBases && isBase(c, candidates)),
  );
}

/**
 * Points that lie inside the footprint, used to look for an existing building
 * even when the click itself landed just outside it.
 */
export function representativePoints(candidate: Candidate, loc: Point) {
  const open = candidate.ring.slice(0, -1);
  if (!open.length) return [];
  const cx = open.reduce((sum, p) => sum + p[0], 0) / open.length;
  const cy = open.reduce((sum, p) => sum + p[1], 0) / open.length;
  const inward = open.map((p) => [p[0] + (cx - p[0]) * 0.2, p[1] + (cy - p[1]) * 0.2]);
  return [loc, [cx, cy], ...inward]
    .filter((p) => ringContains(candidate.ring, p))
    .slice(0, 12);
}

export function describe(candidate: Candidate) {
  const height = heightValue(candidate.props);
  const label = String(candidate.props[CONFIG.typeProperty] || candidate.code || 'part');
  return height ? `${label}, ${height} m` : label;
}

export function roundedHeight(candidate: Candidate) {
  return Math.round(heightOf(candidate) * 10) / 10;
}

/** The tallest footprint lower than this one that it sits on top of, if any. */
export function supportOf(candidate: Candidate, cluster: Candidate[]) {
  let best: any = null;
  cluster.forEach((other) => {
    if (other.key === candidate.key) return;
    if (heightOf(other) >= heightOf(candidate) - 0.05) return;
    const below = shareInside(candidate, other) >= 0.8 || interiorShare(candidate, other) >= 0.5;
    if (below && (!best || heightOf(other) > heightOf(best))) best = other;
  });
  return best;
}

export function partTags(candidate: Candidate, cluster: Candidate[]): Tags {
  const tags = buildTags(candidate.props, true);
  const support = supportOf(candidate, cluster);
  if (support && heightOf(support) >= 0.5) tags.min_height = String(roundedHeight(support));
  return tags;
}

/**
 * The footprints that stand on this one: the ones overlapping it that come later in
 * the order of height, with the larger footprint first among equal heights.
 */
export function stackAbove(item: Candidate, candidates: Candidate[]) {
  const gain = (other: Candidate) => heightOf(other) - heightOf(item);
  const comesAfter = (other: Candidate) =>
    gain(other) > 0.05 || (Math.abs(gain(other)) <= 0.05 && other.area < item.area);
  return candidates
    .filter(
      (other) =>
        other.key !== item.key &&
        comesAfter(other) &&
        boundsOverlap(other.bounds, item.bounds) &&
        (interiorShare(other, item) >= 0.5 || interiorShare(item, other) >= 0.5),
    )
    .sort((a, b) => heightOf(a) - heightOf(b));
}

export function partUse(code: string) {
  if (CONFIG.neverCodes.includes(code)) return 'never';
  if (CONFIG.optionalCodes.includes(code)) return 'optional';
  return 'default';
}

/** The house number in the cadastre code: the last digits, when they are not all zero. */
export function houseNumberOf(item: Candidate) {
  const record = addressOf(item);
  if (record) return record.number;
  const code = String(item.props.CLNP || '').trim();
  if (!/^\d{11}$/.test(code)) return null;
  const number = String(Number(code.slice(6)));
  return number === '0' ? null : number;
}
