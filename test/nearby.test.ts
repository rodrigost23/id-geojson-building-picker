// @ts-nocheck
import { describe, it, vi } from 'vitest';
import { api } from './api';
import { check, iD, mkctx } from './helpers';
import { checkAddress, nearbyAddress, normalizeName, sameValue } from '../src/osm/nearby';

// The address values near a building, found the way the address field of iD finds them, and compared with the cadastre.

vi.mock('../src/editor/context.js', () => ({ getContext: () => globalThis.__ctx, installContextHook: () => {} }));

const LON = -43.2;
const LAT = -22.9;
const COS = Math.cos((LAT * Math.PI) / 180);
/** A point that many meters east and north of the origin. */
const at = (east, north) => [LON + east / (111320 * COS), LAT + north / 110540];

let counter = 0;
/** A named way that runs between two points, added to the graph of the context. */
function road(ctx, tags, from, to) {
  const a = new iD.osmNode({ id: `n-${++counter}`, loc: at(...from) });
  const b = new iD.osmNode({ id: `n-${++counter}`, loc: at(...to) });
  const way = new iD.osmWay({ id: `w-${++counter}`, nodes: [a.id, b.id], tags });
  ctx.perform((g) => g.replace(a).replace(b).replace(way), 'road');
  return way;
}
function point(ctx, tags, where) {
  const node = new iD.osmNode({ id: `n-${++counter}`, loc: at(...where), tags });
  ctx.perform((g) => g.replace(node), 'point');
  return node;
}
const square = (cx, cy, half) => [at(cx - half, cy - half), at(cx + half, cy - half), at(cx + half, cy + half), at(cx - half, cy + half), at(cx - half, cy - half)];
const values = (list) => list.map((item) => item.value);

describe('address values near a building', () => {
  it('finds the named streets within the radius, nearest first, like iD', () => {
    const ctx = mkctx();
    road(ctx, { highway: 'residential', name: 'Rua Perto' }, [-50, 30], [50, 30]);
    road(ctx, { highway: 'residential', name: 'Rua Mais Longe' }, [-50, 120], [50, 120]);
    road(ctx, { highway: 'residential', name: 'Rua Longe Demais' }, [-50, 600], [50, 600]);
    road(ctx, { highway: 'residential' }, [-50, 10], [50, 10]);
    road(ctx, { waterway: 'stream', name: 'Rio Perto' }, [-50, 20], [50, 20]);
    const near = nearbyAddress(ctx, square(0, 0, 10));
    check('only named roads count, nearest first', values(near.street).join() === 'Rua Perto,Rua Mais Longe');
    check('the distance is from the middle of the building to the road, in meters, as iD measures it', Math.abs(near.street[0].distance - 30) < 1 && Math.abs(near.street[1].distance - 120) < 1);
    check('a street beyond 200 m is not offered', !values(near.street).includes('Rua Longe Demais'));
  });

  it('takes suburb, state and postcode from the objects near it', () => {
    const ctx = mkctx();
    point(ctx, { 'addr:suburb': 'Bairro Exemplo', 'addr:state': 'RJ', 'addr:postcode': '20561-016' }, [20, 20]);
    point(ctx, { 'addr:suburb': 'Bairro Exemplo' }, [30, 30]);
    point(ctx, { 'addr:suburb': 'Outro Bairro' }, [90, 90]);
    point(ctx, { postal_code: '20561-100' }, [40, 10]);
    const near = nearbyAddress(ctx, square(0, 0, 10));
    check('each value once, the nearest first', values(near.suburb).join() === 'Bairro Exemplo,Outro Bairro');
    check('the state and the postcode, with the postal_code of a postal area too', values(near.state).join() === 'RJ' && values(near.postcode).sort().join() === '20561-016,20561-100');
  });

  it('finds the city by its boundary, its place and its addr:city', () => {
    const ctx = mkctx();
    road(ctx, { boundary: 'administrative', admin_level: '8', name: 'Rio de Janeiro' }, [-80, 0], [80, 0]);
    road(ctx, { boundary: 'administrative', admin_level: '6', name: 'Região Metropolitana' }, [-80, 5], [80, 5]);
    point(ctx, { place: 'town', name: 'Vila Exemplo' }, [60, 60]);
    point(ctx, { place: 'suburb', name: 'Bairro Exemplo' }, [10, 10]);
    point(ctx, { 'addr:city': 'Niterói' }, [70, 70]);
    const near = nearbyAddress(ctx, square(0, 0, 10));
    check('cities and towns, the city boundary, and what is written in addr:city', values(near.city).sort().join() === 'Niterói,Rio de Janeiro,Vila Exemplo');
    check('a suburb place and a boundary of another level are not cities', !values(near.city).includes('Bairro Exemplo') && !values(near.city).includes('Região Metropolitana'));
  });

  it('does not stop when something near it is broken', () => {
    const ctx = mkctx();
    const way = new iD.osmWay({ id: 'w-broken', nodes: ['n-missing'], tags: { highway: 'residential', name: 'Rua Quebrada' } });
    ctx.perform((g) => g.replace(way), 'broken');
    road(ctx, { highway: 'residential', name: 'Rua Boa' }, [-50, 30], [50, 30]);
    const near = nearbyAddress(ctx, square(0, 0, 10));
    check('the broken way is skipped and the good one is found', values(near.street).join() === 'Rua Boa');
  });
});

describe('comparing the cadastre with the map', () => {
  const NEAR = (street = [], suburb = [], city = [], state = [], postcode = []) => ({
    street: street.map((value, i) => ({ value, distance: 20 + i })),
    suburb: suburb.map((value, i) => ({ value, distance: 20 + i })),
    city: city.map((value, i) => ({ value, distance: 20 + i })),
    state: state.map((value, i) => ({ value, distance: 20 + i })),
    postcode: postcode.map((value, i) => ({ value, distance: 20 + i })),
  });
  const RECORD = { street: 'Rua Doutor João da Silva', suburb: 'Grajaú', postcode: '20561-016', number: '5' };
  const by = (checks, field) => checks.find((c) => c.field === field);

  it('treats abbreviations, accents, capitals and small words as the same name', () => {
    check('the normal form', normalizeName('Rua Dr. João da Silva') === normalizeName('RUA DOUTOR JOAO SILVA'));
    check('av and r', sameValue('street', 'Av. Brasil', 'Avenida Brasil') && sameValue('street', 'R. Alfa', 'Rua Alfa'));
    check('different streets are not the same', !sameValue('street', 'Rua Alfa', 'Rua Beta') && !sameValue('street', 'Rua Alfa', 'Avenida Alfa'));
    check('the postcode is compared by its digits', sameValue('postcode', '20561-016', '20561016'));
  });

  it('writes the way the map spells it when the cadastre means the same', () => {
    const { record, checks } = checkAddress(NEAR(['Rua Dr. João Silva']), RECORD);
    check('the street is the map spelling, marked as such', record.street === 'Rua Dr. João Silva' && by(checks, 'street').source === 'osm' && by(checks, 'street').status === 'match');
    check('and nothing is left to settle', checks.every((c) => c.status !== 'differs'));
  });

  it('keeps the cadastre and marks the field when the map has other values only', () => {
    const { record, checks } = checkAddress(NEAR(['Rua Beta', 'Rua Gama']), RECORD);
    const street = by(checks, 'street');
    check('the cadastre value is kept', record.street === RECORD.street && street.chosen === RECORD.street && street.source === 'cadastre');
    check('the field is marked as different, with the values of the map to pick', street.status === 'differs' && street.options.join() === 'Rua Beta,Rua Gama');
  });

  it('has nothing to say when the map has nothing near it to compare with', () => {
    const { checks } = checkAddress(NEAR(), RECORD);
    check('every field is unknown, and nothing is marked', checks.every((c) => c.status === 'unknown') && by(checks, 'street').chosen === RECORD.street);
  });

  it('uses what the user picked, and says it was picked', () => {
    const { record, checks } = checkAddress(NEAR(['Rua Beta']), RECORD, { street: 'Rua Beta' });
    check('the picked value is written', record.street === 'Rua Beta' && by(checks, 'street').source === 'user' && by(checks, 'street').status === 'match');
    const typed = checkAddress(NEAR(['Rua Beta']), RECORD, { street: 'Rua Que Eu Escolhi' });
    check('a value that is on no street of the map is still used, and still marked', typed.record.street === 'Rua Que Eu Escolhi' && by(typed.checks, 'street').status === 'differs');
  });

  it('settles the suburb, the city, the state and the postcode the same way', () => {
    const { record, checks } = checkAddress(NEAR([], ['GRAJAU'], ['Rio de Janeiro'], ['RJ'], ['20561016']), { ...RECORD });
    check('suburb and postcode written as the map has them', record.suburb === 'GRAJAU' && record.postcode === '20561016');
    check('the city and the state of the configuration match the map', by(checks, 'city').status === 'match' && by(checks, 'state').status === 'match');
    const other = checkAddress(NEAR([], [], ['Niterói'], ['SP']), RECORD);
    check('a city and a state that the map does not have are marked', by(other.checks, 'city').status === 'differs' && by(other.checks, 'state').status === 'differs');
  });
});

describe('the address in the plan and in the panel', () => {
  const footprint = (key, code, height, [x, y, w, h]) => {
    const p = (px, py) => at(px * 2, -py * 2);
    const ring = [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h), p(x, y)];
    const xs = ring.map((q) => q[0]);
    const ys = ring.map((q) => q[1]);
    return { key, props: { ALTURA: height, Tipo: code, CLNP: '00000100010' }, ring, bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], area: api.ringArea(ring), code, distance: 0 };
  };
  function start(streets) {
    const ctx = mkctx();
    ctx.project = (p) => p;
    ctx.mapNode = () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }) });
    globalThis.__ctx = ctx;
    streets.forEach((name, i) => road(ctx, { highway: 'residential', name }, [-60, -50 - i * 30], [60, -50 - i * 30]));
    api.addressCache.clear();
    api.addressCache.set('00000100010', { street: 'Rua Doutor João da Silva', suburb: 'Grajaú', number: '5', postcode: '20561-016', levels: 2, name: null });
    const list = [footprint('A', 'A101', 9, [1, 1, 8, 6])];
    api.composeInit(at(8, -6), list, list);
    api.composeOpen();
    cancelAnimationFrame(api.compose.frame);
    return ctx;
  }
  const panel = () => document.getElementById('building-picker-panel');

  it('writes the street as the map has it', () => {
    const ctx = start(['Rua Dr. João Silva']);
    const plan = api.composePlan(ctx);
    check('the tag is the map spelling', plan.buildings[0].outline.tags['addr:street'] === 'Rua Dr. João Silva');
    check('the panel says so, and does not warn', /Written as the map has it: street/.test(panel().textContent) && !/is not on the map/.test(panel().textContent));
  });

  it('warns when the street is not on the map, and lets the user pick one that is', () => {
    const ctx = start(['Rua Beta', 'Rua Gama']);
    let plan = api.composePlan(ctx);
    check('the cadastre value is written for now', plan.buildings[0].outline.tags['addr:street'] === 'Rua Doutor João da Silva');
    check('the address section warns and offers the cadastre value and the streets near it', /Street "Rua Doutor João da Silva" is not on the map near the building/.test(panel().textContent) && ['Rua Beta', 'Rua Gama'].every((s) => [...panel().querySelectorAll('[aria-pressed]')].some((b) => b.textContent === s)));
    [...panel().querySelectorAll('[aria-pressed]')].find((b) => b.textContent === 'Rua Beta').click();
    plan = api.compose.plan;
    check('picking one writes it, and it is marked as chosen', plan.buildings[0].outline.tags['addr:street'] === 'Rua Beta' && /Street, as chosen/.test(panel().textContent));
    [...panel().querySelectorAll('[aria-pressed]')].find((b) => b.textContent === 'Rua Doutor João da Silva').click();
    check('and the cadastre value can be taken back', api.compose.plan.buildings[0].outline.tags['addr:street'] === 'Rua Doutor João da Silva');
  });

  it('says nothing when the map has no street near the building', () => {
    const ctx = start([]);
    api.composePlan(ctx);
    check('no warning', !/is not on the map/.test(panel().textContent) && !/Written as the map has it/.test(panel().textContent));
  });

  it('a change of choice counts as a change, so the presets go away', () => {
    start(['Rua Beta']);
    check('the presets are there when nothing was changed', Boolean(panel().querySelector('[data-presets]')));
    [...panel().querySelectorAll('[aria-pressed]')].find((b) => b.textContent === 'Rua Beta').click();
    check('and gone after the user picks a street', !panel().querySelector('[data-presets]'));
  });

  it('the direct add writes the street as the map has it', () => {
    const ctx = start(['Rua Dr. João Silva']);
    api.composeClose();
    const item = footprint('A', 'A101', 9, [1, 1, 8, 6]);
    api.addFootprint(ctx, at(8, -6), item, [item], false);
    const way = Object.values(ctx.g.entities).find((e) => e && e.type === 'way' && e.tags.building);
    check('the building was added with the street as the map has it', way && way.tags['addr:street'] === 'Rua Dr. João Silva');
    check('and the rest of the address as the cadastre has it', way.tags['addr:housenumber'] === '5' && way.tags['addr:suburb'] === 'Grajaú');
  });

  it('the direct add keeps the cadastre value when the map has other streets only', () => {
    const ctx = start(['Rua Beta']);
    api.composeClose();
    const item = footprint('A', 'A101', 9, [1, 1, 8, 6]);
    api.addFootprint(ctx, at(8, -6), item, [item], false);
    const way = Object.values(ctx.g.entities).find((e) => e && e.type === 'way' && e.tags.building);
    check('nothing is invented: the cadastre street is written', way && way.tags['addr:street'] === 'Rua Doutor João da Silva');
  });
});
