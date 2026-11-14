// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { around as aroundIn, check, iD, mkctx, readFeatures, toCandidates } from './helpers';

// Bases that enclose a courtyard are joined into one outline with a hole, written as multipolygon relations.

describe('holes: create', () => {
  const C = api.compose;
  const all = toCandidates(readFeatures('hole.json'));
  const loc = [-43.23775, -22.92991];
  const cands = aroundIn(all, loc, 40);
  const near = cands.filter((c) => c.distance <= 4);

  it('creates the outer way, the inner way and the relations', () => {
    const ctx = mkctx(); api.composeInit(loc, cands, near); C.open = true;
    console.log('bases', C.bases.map((b) => b.item.key + ' ' + Math.round(b.item.area) + ' ' + b.item.code + ' modes ' + C.mode.get(b.item.key)));
    C.mode.set('844082', 'in'); const plan = api.composePlan(ctx); console.log('ok', plan.ok, 'notes', plan.notes);
    const b = plan.buildings[0];
    check('the plan has a building', Boolean(b));
    console.log('holes', b.outline.holes.map((h) => Math.round(api.ringArea(h))), 'outline area', Math.round(api.ringArea(b.outline.ring)), 'tags', JSON.stringify(b.outline.tags), 'ground', !!b.ground, 'parts', b.parts.length);
    check('has a hole', b.outline.holes.length >= 1);
    api.composeApply(ctx);
    const ents = Object.values(ctx.g.entities).filter(Boolean);
    const rels = ents.filter((e) => e.type === 'relation'); console.log('relations', rels.map((r) => r.tags.type + ' ' + (r.tags.building || r.tags['building:part']) + ' h' + r.tags.height + ' members ' + r.members.map((m) => m.role).join(',')));
    const ways = ents.filter((e) => e.type === 'way'); console.log('ways', ways.length, 'nodes', ents.filter((e) => e.type === 'node').length);
    check('one building relation', rels.filter((r) => r.tags.building).length === 1);
    check('inner role', rels.some((r) => r.members.some((m) => m.role === 'inner')));
    check('no tagged outer ways', ways.filter((x) => x.tags.building && !x.tags['building:part']).length === 0);
    const geom = (r) => { try { return iD.osmJoinWays(r.members.filter((m) => m.type === 'way').map((m) => ctx.g.entity(m.id)), ctx.g).length; } catch (e) { return 'err ' + e.message; } };
    rels.forEach((r) => console.log('join', r.id, geom(r)));
    const rb = rels.find((r) => r.tags.building); const inner = ctx.g.entity(rb.members.find((m) => m.role === 'inner').id);
    const outer = ctx.g.entity(rb.members.find((m) => m.role === 'outer').id);
    check('rings closed', outer.isClosed() && inner.isClosed());
  });
});
