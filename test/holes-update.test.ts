// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { around as aroundIn, check, iD, mkctx, readFeatures, toCandidates } from './helpers';

// An existing building, mapped as a plain way or as a relation, takes an outline with a hole.

describe('holes: update', () => {
  const C = api.compose;
  const all = toCandidates(readFeatures('hole.json'));
  const loc = [-43.23775, -22.92991];
  const cands = aroundIn(all, loc, 40);
  const near = cands.filter((c) => c.distance <= 4);
  function setup(ctx) { api.composeInit(loc, cands, near); C.open = true; C.mode.set('844082', 'in'); return api.composePlan(ctx); }

  it('turns an existing plain way into a multipolygon, then updates the relation', () => {
    // A: existing plain way with the union outline, tagged, with an old part
    const ctx = mkctx(); let plan = setup(ctx); const ring = plan.buildings[0].outline.ring;
    const open = ring.slice(0, -1); const nodes = open.map((l) => new iD.osmNode({ loc: l })); const way = new iD.osmWay({ nodes: [...nodes.map((n) => n.id), nodes[0].id], tags: { building: 'yes', height: '30', 'addr:street': 'Rua X' } });
    ctx.perform(...nodes.map((n) => iD.actionAddEntity(n)), iD.actionAddEntity(way));
    plan = setup(ctx); const b = plan.buildings[0]; console.log('A kind', b.existing && b.existing.kind, b.existing && b.existing.action, b.options.map((o) => o.value + ':' + o.enabled).join(' '));
    check('A update available', b.options.find((o) => o.value === 'update').enabled);
    C.existingAction = 'update'; plan = api.composePlan(ctx); api.composeApply(ctx);
    const ents = Object.values(ctx.g.entities).filter(Boolean); const rels = ents.filter((e) => e.type === 'relation');
    const w0 = ctx.g.entity(way.id);
    check('A way kept, untagged', w0 && Object.keys(w0.tags).length === 0);
    const rb = rels.find((r) => r.tags.building); console.log('A rel tags', JSON.stringify(rb && rb.tags));
    check('A relation has outer way id kept', rb && rb.members.some((m) => m.role === 'outer' && m.id === way.id) && rb.members.some((m) => m.role === 'inner'));
    check('A street kept', rb && rb.tags['addr:street'] === 'Rua X');
    check('A one building relation', rels.filter((r) => r.tags.building).length === 1);
    // B: apply again on the relation
    plan = setup(ctx); const b2 = plan.buildings[0]; console.log('B kind', b2.existing && b2.existing.kind, !!(b2.existing && b2.existing.relation), b2.options.map((o) => o.value + ':' + o.enabled).join(' '));
    C.existingAction = 'update'; api.composeApply(ctx);
    const rels2 = Object.values(ctx.g.entities).filter((e) => e && e.type === 'relation');
    const bl = rels2.filter((r) => r.tags.building);
    check('B still one building relation', bl.length === 1);
    check('B one outer, inner kept', bl[0].members.filter((m) => m.role === 'outer').length === 1 && bl[0].members.filter((m) => m.role === 'inner').length === plan.buildings[0].outline.holes.length);
    const ways = Object.values(ctx.g.entities).filter((e) => e && e.type === 'way'); console.log('ways', ways.length, 'relations', rels2.length);
    check('B no orphan inner ways', ways.every((x) => rels2.some((r) => r.members.some((m) => m.id === x.id)) || x.tags['building:part'] || x.tags.building));
    {
      const g = ctx.g; const everything = Object.values(g.entities).filter(Boolean); const miss = [];
      everything.forEach((e) => {
        if (e.type === 'way') e.nodes.forEach((n) => { if (!g.hasEntity(n)) miss.push(e.id + '->' + n); });
        if (e.type === 'relation') e.members.forEach((m) => { if (!g.hasEntity(m.id)) miss.push(e.id + '=>' + m.id); });
      });
      console.log('missing refs', miss.join(' ') || 'none'); check('graph integrity', miss.length === 0);
      console.log(everything.filter((e) => e.type === 'way').map((e) => e.id + ' n' + e.nodes.length + ' ' + JSON.stringify(e.tags)).join('\n'));
    }
    // C: tags only on relation
    C.existingAction = 'tags'; api.composePlan(ctx);
  });
});
