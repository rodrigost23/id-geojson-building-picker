import { CONFIG } from '../config.js';
import { cacheReady, cachedFootprints, rememberSearch } from './cache.js';
import type { StoredFootprint } from './cache.js';
import { interiorShare, rankCandidates, shareInside } from './candidates.js';
import { distanceMeters, outerRing, ringArea, ringBounds } from '../geometry/local.js';
import { typeCode } from '../osm/tags.js';
import type { Candidate, Point } from '../types.js';

/**
 * The footprints within a radius of a point. The service is asked for a wider circle than needed and the answer is
 * kept, so the next points inside that circle are answered without a request.
 */
export async function fetchCandidates(loc: Point, radiusMeters: number) {
  await cacheReady();
  const within = (list: Candidate[]) => list.filter((c) => c.distance <= radiusMeters + 0.05);
  const known = cachedFootprints(loc, radiusMeters);
  if (known) return within(rankCandidates(known as Candidate[], loc));
  const searched = Math.max(radiusMeters, CONFIG.cacheRadiusMeters);
  const found = await requestFootprints(loc, searched);
  rememberSearch(loc, searched, found);
  return within(rankCandidates(found as Candidate[], loc));
}

async function requestFootprints(loc: Point, radiusMeters: number): Promise<StoredFootprint[]> {
  const params = new URLSearchParams({
    where: '1=1',
    geometry: JSON.stringify({ x: loc[0], y: loc[1], spatialReference: { wkid: 4326 } }),
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    distance: String(radiusMeters),
    units: 'esriSRUnit_Meter',
    outFields: `FID,COD_LOTE,CLNP,${CONFIG.heightProperty},${CONFIG.typeProperty}`,
    outSR: '4326',
    returnGeometry: 'true',
    f: 'geojson',
  });
  const response = await fetch(`${CONFIG.serviceUrl}?${params.toString()}`);
  if (!response.ok) throw new Error(`Service answered ${response.status}`);
  const data = await response.json();
  const features = Array.isArray(data.features) ? data.features : [];

  return features
    .filter((f: any) => f.geometry && /Polygon/.test(f.geometry.type))
    .map((feature: any) => {
      const ring = outerRing(feature.geometry);
      const props = feature.properties || {};
      return {
        key: String(feature.id ?? JSON.stringify(ring[0])),
        props,
        ring,
        bounds: ringBounds(ring),
        area: ringArea(ring),
        code: typeCode(props),
      };
    });
}

/**
 * The footprints near a point. When the point lies in a base that reaches beyond the search
 * radius (a large condominium), the pieces standing on that base are fetched too, since a
 * tower can be farther from the click than the radius.
 */
export async function fetchCandidatesWide(loc: Point) {
  const list = await fetchCandidates(loc, CONFIG.maxRadiusMeters);
  const holders = list.filter((c) => c.distance <= 0.05 && CONFIG.baseCodes.includes(c.code));
  const seen = new Set(list.map((c) => c.key));
  const extra: any[] = [];
  for (const holder of holders) {
    const [minX, minY, maxX, maxY] = holder.bounds;
    const corners = [[minX, minY], [minX, maxY], [maxX, minY], [maxX, maxY]];
    if (Math.max(...corners.map((corner) => distanceMeters(loc, corner))) <= CONFIG.maxRadiusMeters) continue;
    const center = [(minX + maxX) / 2, (minY + maxY) / 2];
    const radius = Math.max(...corners.map((corner) => distanceMeters(center, corner))) + 2;
    if (radius > CONFIG.maxWidenMeters) continue;
    const more = await fetchCandidates(center, radius);
    more.forEach((c) => {
      if (seen.has(c.key) || CONFIG.baseCodes.includes(c.code)) return;
      if (interiorShare(c, holder) < 0.3 && shareInside(c, holder) < 0.5) return;
      seen.add(c.key);
      extra.push(c);
    });
  }
  return extra.length ? rankCandidates([...list, ...extra], loc) : list;
}
