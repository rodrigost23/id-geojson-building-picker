// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { around as aroundIn, check, mkctx, readFeatures, toCandidates } from './helpers';

// A large condominium: one base 7.8 m high with five towers on it, clicked in four orders.
// The service is mocked from the captured footprints so the wide fetch can be exercised.

describe('condominium', () => {
  const all = toCandidates(readFeatures('cond.json'));
  const raw = readFeatures('cond.json');
  const fetchLog = [];

  globalThis.fetch = async (url) => {
    url = String(url);
    const u = new URL(url);
    const g = JSON.parse(u.searchParams.get('geometry'));
    const dist = Number(u.searchParams.get('distance'));
    fetchLog.push(dist);
    const p = [g.x, g.y];
    const feats = raw.filter((f) => {
      const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0];
      return api.ringContains(ring, p) || api.distanceToRing(ring, p) <= dist;
    });
    return { ok: true, json: async () => ({ features: feats }) };
  };

  const baseLoc = [-43.25797, -22.92280];
  const cen = (c) => {
    const o = c.ring.slice(0, -1);
    return [o.reduce((a, p) => a + p[0], 0) / o.length, o.reduce((a, p) => a + p[1], 0) / o.length];
  };

  async function click(ctx, loc) {
    const cands = await api.fetchCandidatesWide(loc);
    const near = cands.filter((c) => c.distance <= 4);
    const primary = api.choosePrimary(near, cands);
    const parts = api.overlappingParts(primary, cands);
    console.log('click: candidates', cands.length, '->', primary.code, primary.props.ALTURA.toFixed(1), Math.round(primary.area), 'parts', parts.map((p) => p.code + ' ' + p.props.ALTURA.toFixed(0)).join(', '));
    api.addFootprint(ctx, loc, primary, cands, false);
  }

  function verify(ctx) {
    const ways = Object.values(ctx.g.entities).filter((e) => e && e.type === 'way');
    const outline = ways.filter((x) => x.tags.building);
    const parts = ways.filter((x) => x.tags['building:part']);
    check('one outline at the tallest height', outline.length === 1 && outline[0].tags.height === '54');
    check('ground part keeps 7.8 m', parts.some((x) => x.tags.height === '7.8' && !x.tags.min_height && x.tags.source === 'IPP'));
    check('five tower parts standing on the base', parts.filter((x) => x.tags.min_height).length === 5);
    check('towers on the base start at 7.8 m', parts.filter((x) => x.tags.min_height === '7.8').length === 2);
  }

  const towers = all.filter((c) => c.props.ALTURA > 25 && c.props.COD_LOTE === '231015');
  const orders = [
    ['base', () => [baseLoc]],
    ['tower', () => [cen(towers[0])]],
    ['tower then base', () => [cen(towers[1]), baseLoc]],
    ['base then tower', () => [baseLoc, cen(towers[2])]],
  ];

  for (const [name, locations] of orders) {
    it(`gives the same building when clicked: ${name}`, async () => {
      const ctx = mkctx();
      for (const l of locations()) await click(ctx, l);
      verify(ctx);
    });
  }
});
