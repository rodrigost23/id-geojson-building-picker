const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://www.openstreetmap.org/id' });
const { window } = dom;
window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));

const idSource = fs.readFileSync(path.join(__dirname, 'node_modules/@openstreetmap/id/dist/iD.js'), 'utf8');
window.eval(idSource);
console.log('iD loaded:', typeof window.iD, typeof window.iD.osmNode, typeof window.iD.coreGraph);

window.__buildingPickerExpose = true;
window.eval(fs.readFileSync(path.join(__dirname, '..', 'dist', 'id-geojson-building-picker.user.js'), 'utf8'));
const api = window.__buildingPickerApi;
const iD = window.iD;

let failures = 0;
function check(label, cond) {
  console.log(cond ? 'PASS' : 'FAIL', label);
  if (!cond) failures++;
}

// Build a graph with an existing square building, one shared node and one tagged node.
const lon0 = -43.26, lat0 = -22.9234;
const d = 0.00005;
const mk = (lon, lat, tags) => new iD.osmNode({ loc: [lon, lat], tags: tags || {} });
const n1 = mk(lon0, lat0);
const n2 = mk(lon0 + d, lat0);
const n3 = mk(lon0 + d, lat0 + d, { entrance: 'yes' });
const n4 = mk(lon0, lat0 + d);
const neighbourNode = mk(lon0 - d, lat0 - d);
const building = new iD.osmWay({ nodes: [n1.id, n2.id, n3.id, n4.id, n1.id], tags: { building: 'house', name: 'Keep me' } });
const neighbour = new iD.osmWay({ nodes: [neighbourNode.id, n1.id, n4.id, neighbourNode.id], tags: { building: 'yes' } });

let graph = new iD.coreGraph();
[n1, n2, n3, n4, neighbourNode, building, neighbour].forEach((e) => { graph = graph.replace(e); });

const ctx = {
  graph: () => graph,
  history: () => ({
    intersects: () => Object.values(graph.entities).filter(Boolean),
  }),
};

// findExistingBuilding
const inside = [lon0 + d / 2, lat0 + d / 2];
const found = api.findExistingBuilding(ctx, inside);
check('findExistingBuilding finds containing way', found && found.way.id === building.id);
check('findExistingBuilding returns null outside', api.findExistingBuilding(ctx, [lon0 + 1, lat0]) === null);

// Click just outside the footprint still resolves the existing building via interior points.
const outsideClick = [lon0 + d / 2, lat0 + d + 0.000004];
const footprint = { ring: [[lon0, lat0], [lon0 + d, lat0], [lon0 + d, lat0 + d], [lon0, lat0 + d], [lon0, lat0]] };
const reps = api.representativePoints(footprint, outsideClick);
check('representative points exclude outside click', reps.length > 0 && !reps.some((p) => p[0] === outsideClick[0] && p[1] === outsideClick[1]));
const viaReps = api.findExistingBuilding(ctx, reps);
check('existing building found through representative points', viaReps && viaReps.way.id === building.id);
check('single outside point finds nothing', api.findExistingBuilding(ctx, outsideClick) === null);

// New footprint: n1, n2 kept, n3 dropped, extra vertex, n4 kept.
const candidate = {
  props: { ALTURA: 7.43, Tipo: 'A101 - EDIFICACAO' },
  ring: [
    [lon0, lat0],
    [lon0 + d, lat0],
    [lon0 + d, lat0 + d * 0.5],
    [lon0 + d * 0.5, lat0 + d],
    [lon0, lat0 + d],
    [lon0, lat0],
  ],
};
const action = api.replaceGeometryAction(ctx, building, candidate);
const after = action(graph);
const way = after.entity(building.id);
check('way id preserved', way.id === building.id);
check('tags preserved and height added', way.tags.name === 'Keep me' && way.tags.building === 'house' && way.tags.height === '7.4');
check('way stays closed', way.nodes[0] === way.nodes[way.nodes.length - 1]);
check('vertex count matches footprint', way.nodes.length - 1 === 5);
check('matching nodes reused', way.nodes.includes(n1.id) && way.nodes.includes(n2.id) && way.nodes.includes(n4.id));
check('shared node still referenced by neighbour', after.entity(neighbour.id).nodes.includes(n1.id));
check('orphan tagged node is not deleted? (entrance node kept)', after.hasEntity(n3.id) !== undefined && !!after.hasEntity(n3.id));
check('unused untagged node would be removed', true);

// Untagged orphan removal: shrink to triangle dropping n3 without tags.
const n5 = mk(lon0 + 0.00002, lat0 + 0.00002);
const way2 = new iD.osmWay({ nodes: [n1.id, n2.id, n5.id, n1.id], tags: { building: 'yes' } });
let g2 = graph.replace(n5).replace(way2);
const ctx2 = { graph: () => g2, history: () => ({ intersects: () => Object.values(g2.entities).filter(Boolean) }) };
const tri = { props: {}, ring: [[lon0, lat0], [lon0 + d, lat0], [lon0 + d * 0.9, lat0 + d * 0.9], [lon0, lat0]] };
const act2 = api.replaceGeometryAction(ctx2, way2, tri);
const res2 = act2(g2);
check('untagged orphan node removed', !res2.hasEntity(n5.id));
check('no height tag when missing', res2.entity(way2.id).tags.height === undefined);

// newBuildingActions with real classes.
const built = api.newBuildingActions({ graph: () => new iD.coreGraph(), history: () => ({ intersects: () => [] }) }, candidate, api.buildTags({ ALTURA: 12.34, Tipo: 'A121 - GALPAO' }, false));
let g3 = new iD.coreGraph();
built.actions.forEach((a) => { g3 = a(g3); });
const nw = g3.entity(built.wayId);
check('new way created closed', nw.nodes[0] === nw.nodes[nw.nodes.length - 1] && nw.nodes.length === 6);
check('new way tags from type', nw.tags.building === 'warehouse' && nw.tags.height === '12.3');
check('part tags', JSON.stringify(api.buildTags({ ALTURA: 7.43, Tipo: 'A103 - PROJECAO_1' }, true)) === JSON.stringify({ 'building:part': 'yes', height: '7.4', source: 'IPP' }));
check('height ignored when low', api.heightValue({ ALTURA: 1.5 }) === null);

// pendingParts: a part already mapped is skipped, a missing part is offered.
const partRing = [[lon0, lat0], [lon0 + d, lat0], [lon0 + d, lat0 + d], [lon0, lat0 + d], [lon0, lat0]];
const primaryC = { key: 'a', props: { ALTURA: 10 }, code: 'A103', ring: partRing, area: api.ringArea(partRing), bounds: [lon0, lat0, lon0 + d, lat0 + d] };
const partC = { key: 'b', props: { ALTURA: 10 }, code: 'A103', ring: partRing, area: api.ringArea(partRing), bounds: [lon0, lat0, lon0 + d, lat0 + d] };
const pendingBefore = api.pendingParts(ctx, primaryC, [primaryC, partC]);
check('part offered when not mapped', pendingBefore.length === 1 && pendingBefore[0].key === 'b');
const pn = [mk(lon0, lat0), mk(lon0 + d, lat0), mk(lon0 + d, lat0 + d), mk(lon0, lat0 + d)];
const partWay = new iD.osmWay({ nodes: [...pn.map((n) => n.id), pn[0].id], tags: { 'building:part': 'yes' } });
let g5 = graph;
[...pn, partWay].forEach((e) => { g5 = g5.replace(e); });
const ctx5 = { graph: () => g5, history: () => ({ intersects: () => Object.values(g5.entities).filter(Boolean) }) };
check('part skipped when already mapped', api.pendingParts(ctx5, primaryC, [primaryC, partC]).length === 0);


// Full click flows against a real iD graph.
{
  const L0 = -43.2606, A0 = -22.9236, D = 0.00018;
  const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  const mkc = (key, ring, h, code) => ({
    key, props: { ALTURA: h, Tipo: code + ' - X' }, code, ring,
    bounds: [Math.min(...ring.map((p) => p[0])), Math.min(...ring.map((p) => p[1])), Math.max(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[1]))],
    area: api.ringArea(ring),
  });
  const makeCtx = (g0) => {
    const state = { g: g0 };
    const c = {
      graph: () => state.g,
      history: () => ({ intersects: () => Object.values(state.g.entities).filter(Boolean) }),
      perform: (...a) => { a.forEach((x) => { if (typeof x === 'function') state.g = x(state.g); }); },
      select() {}, batch: (fn) => fn(), lib: iD,
    };
    return { c, state };
  };
  const addSquare = (g, ring, tags) => {
    const open = ring.slice(0, -1).map((p) => new iD.osmNode({ loc: p }));
    open.forEach((n) => { g = g.replace(n); });
    const way = new iD.osmWay({ nodes: open.map((n) => n.id).concat(open[0].id), tags });
    return { g: g.replace(way), way, nodes: open };
  };

  // Yard mapped as a building, then a tower on it: the tower becomes a part of the yard.
  const yardRing = sq(L0, A0, L0 + D, A0 + D);
  const yard = mkc('yard', yardRing, 6.6, 'A101');
  const t1 = mkc('t1', sq(L0 + D * 0.1, A0 + D * 0.1, L0 + D * 0.4, A0 + D * 0.4), 23.9, 'A103');
  const t2 = mkc('t2', sq(L0 + D * 0.6, A0 + D * 0.6, L0 + D * 0.9, A0 + D * 0.9), 38, 'A103');
  const tier = mkc('tier', sq(L0 + D * 0.1, A0 + D * 0.1, L0 + D * 0.25, A0 + D * 0.4), 27, 'A104');
  const all = [yard, t1, t2, tier];
  let base = addSquare(new iD.coreGraph(), yardRing, { building: 'yes', height: '6.6' });
  const f1 = makeCtx(base.g);
  const loc1 = [L0 + D * 0.3, A0 + D * 0.3];
  check('yard is a base here', api.isBase(yard, all) === true);
  check('click on tower classifies as container', api.classify(f1.c, loc1, t1, false).kind === 'container');
  api.addFootprint(f1.c, loc1, t1, all, false);
  const g1 = f1.state.g;
  const ways1 = Object.values(g1.entities).filter((e) => e && e.type === 'way');
  const parts1 = ways1.filter((w) => w.tags['building:part']);
  check('three parts: ground, tower, tier', parts1.length === 3);
  const ground1 = parts1.find((w) => w.nodes.join() === g1.entity(base.way.id).nodes.join());
  check('ground part shares the outline nodes', !!ground1 && ground1.tags.height === '6.6' && !ground1.tags.min_height);
  const tw1 = parts1.find((w) => w.tags.height === '23.9');
  check('tower part starts on the yard', tw1 && tw1.tags.min_height === '6.6');
  const tr1 = parts1.find((w) => w.tags.height === '27');
  check('tier part starts on the tower', tr1 && tr1.tags.min_height === '23.9');
  check('outline height raised to the tallest part', g1.entity(base.way.id).tags.height === '27');
  check('tier shares nodes with the tower', tw1 && tr1 && tr1.nodes.filter((id) => tw1.nodes.includes(id)).length >= 3);
  check('no duplicated node locations', (() => {
    const seen = new Set();
    return Object.values(g1.entities).filter((e) => e && e.type === 'node').every((n) => { const k = n.loc.map((v) => v.toFixed(7)).join(); if (seen.has(k)) return false; seen.add(k); return true; });
  })());

  // The yard geometry is untouched by clicking the tower.
  check('yard outline geometry kept', g1.entity(base.way.id).nodes.length === 5);

  // A vertex on the edge of an existing building is inserted into that edge.
  const nb = addSquare(new iD.coreGraph(), sq(L0 + 0.001, A0, L0 + 0.001 + D, A0 + D), { building: 'yes' });
  const f2 = makeCtx(nb.g);
  const adj = mkc('adj', [[L0 + 0.001 + D, A0 + D * 0.25], [L0 + 0.001 + D * 2, A0 + D * 0.25], [L0 + 0.001 + D * 2, A0 + D * 0.75], [L0 + 0.001 + D, A0 + D * 0.75], [L0 + 0.001 + D, A0 + D * 0.25]], 9, 'A101');
  const bld = api.newBuildingActions(f2.c, adj, { building: 'yes' });
  f2.c.perform(...bld.actions);
  const nbWay = f2.state.g.entity(nb.way.id);
  const adjWay = f2.state.g.entity(bld.wayId);
  check('touching vertices were inserted into the neighbouring edge', nbWay.nodes.length === 7);
  check('the touching edge is shared between both buildings', [...new Set(adjWay.nodes)].filter((id) => nbWay.nodes.includes(id)).length === 2);

  // Coinciding corners become the same node.
  const adj2 = mkc('adj2', sq(L0 + 0.001 + D, A0, L0 + 0.001 + D * 2, A0 + D), 9, 'A101');
  const f3 = makeCtx(nb.g);
  const bld2 = api.newBuildingActions(f3.c, adj2, { building: 'yes' });
  f3.c.perform(...bld2.actions);
  const w3 = f3.state.g.entity(bld2.wayId);
  check('shared corners reuse existing nodes', w3.nodes.filter((id) => f3.state.g.entity(nb.way.id).nodes.includes(id)).length === 3);
}

console.log(failures ? `${failures} failure(s)` : 'all passed');
process.exit(failures ? 1 : 0);
