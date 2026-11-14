// @ts-nocheck
import { beforeEach, describe, it } from 'vitest';
import { api } from './api';
import { check, readFeatures } from './helpers';

// The footprint service is mocked from captured footprints, and every request is counted.

describe('cache', () => {
  const raw = readFeatures('cond.json');
  const requests = [];

  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    const g = JSON.parse(u.searchParams.get('geometry'));
    const dist = Number(u.searchParams.get('distance'));
    requests.push(dist);
    const p = [g.x, g.y];
    const feats = raw.filter((f) => {
      const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0];
      return api.ringContains(ring, p) || api.distanceToRing(ring, p) <= dist;
    });
    return { ok: true, json: async () => ({ features: feats }) };
  };

  const base = [-43.25797, -22.9228];
  /** A point a number of meters east of the base point. */
  const east = (meters) => [base[0] + meters / (111320 * Math.cos((base[1] * Math.PI) / 180)), base[1]];

  beforeEach(async () => {
    await api.clearCache();
    requests.length = 0;
  });

  it('answers a point near an earlier search without asking the service', async () => {
    await api.fetchCandidates(base, 15);
    check('first search asks once, wider than the radius', requests.length === 1 && requests[0] === 40);
    const again = await api.fetchCandidates(east(20), 15);
    check('a point 20 m away is served from the earlier search', requests.length === 1 && Array.isArray(again));
    await api.fetchCandidates(east(30), 15);
    check('a point 30 m away is outside the kept circle, so the service is asked', requests.length === 2);
  });

  it('gives the same footprints as asking the service', async () => {
    const live = (await api.fetchCandidates(east(20), 15)).map((c) => `${c.key}:${c.distance.toFixed(2)}`).sort();
    await api.clearCache();
    await api.fetchCandidates(base, 15);
    const cached = (await api.fetchCandidates(east(20), 15)).map((c) => `${c.key}:${c.distance.toFixed(2)}`).sort();
    check('same footprints and distances', live.length > 0 && JSON.stringify(live) === JSON.stringify(cached));
  });
});
