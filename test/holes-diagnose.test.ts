// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { around as aroundIn, readFeatures, toCandidates } from './helpers';

// Diagnostic only: for the footprints of one lot, which subsets unite into one ring and which do not.
// It asserts nothing. Run it with DIAGNOSE=1 npx vitest run test/holes-diagnose.test.ts

describe.skipIf(!process.env.DIAGNOSE)('holes: diagnose', () => {
  it('lists which subsets of bases unite', () => {
    const all = toCandidates(readFeatures('hole.json'));
    const loc = [-43.23775, -22.92991];
    const cands = aroundIn(all, loc, 40);
    const bases = cands.filter((c) => c.code === 'A101' && c.props.COD_LOTE === '874852');
    console.log('bases', bases.map((b) => b.key + ' ' + b.props.ALTURA.toFixed(1) + ' ' + Math.round(b.area)));

    // all subsets of size 2..5: which unite, and why not
    const subsets = (a, n) => (!n ? [[]] : a.flatMap((x, i) => subsets(a.slice(i + 1), n - 1).map((r) => [x, ...r])));
    for (const n of [2, 3, 4, 5]) {
      for (const sub of subsets(bases, n)) {
        let ring = sub[0].ring, ok = true;
        const rest = sub.slice(1);
        while (rest.length && ok) {
          const i = rest.findIndex((it) => api.ringUnion(ring, it.ring));
          if (i < 0) { ok = false; break; }
          ring = api.ringUnion(ring, rest[i].ring);
          rest.splice(i, 1);
        }
        console.log(sub.map((b) => b.key).join('+'), ok ? 'UNION area ' + Math.round(api.ringArea(ring)) : 'FAIL');
      }
    }
  });
});
