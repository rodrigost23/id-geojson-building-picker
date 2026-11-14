// @ts-nocheck
import { describe, it, vi } from 'vitest';
import { api } from './api';
import { check, mkctx } from './helpers';

// A part can be used as the building: what it stands on is left out and nothing is cut out of it. This works on a
// part that cannot be split off, which shows a dimmed button with the reason.

vi.mock('../src/editor/context.js', () => ({ getContext: () => globalThis.__ctx, installContextHook: () => {} }));

const LON = -43.2;
const LAT = -22.9;
const COS = Math.cos((LAT * Math.PI) / 180);
const point = (x, y) => [LON + (x * 2) / (111320 * COS), LAT - (y * 2) / 110540];

function footprint(key, code, height, [x, y, w, h]) {
  const ring = [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h), point(x, y)];
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return { key, props: { ALTURA: height, Tipo: code }, ring, bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], area: api.ringArea(ring), code, distance: 0 };
}

// The base is 20 by 10 cells. The wide part is 20 by 9 and leaves a sliver on top and one at the bottom of the base.
const list = () => [
  footprint('B', 'A101', 4, [2, 3, 20, 10]),
  footprint('G', 'A103', 6, [2, 3.5, 20, 9]),
  footprint('Y', 'A104', 9, [6, 6, 8, 4]),
];

const C = api.compose;
const ctx = mkctx();
ctx.project = (p) => p;
globalThis.__ctx = ctx;

function start() {
  api.composeInit(point(12, 8), list(), list());
  api.composeOpen();
  cancelAnimationFrame(C.frame);
  return document.getElementById('building-picker-panel');
}
const row = (panel, key) => panel.querySelector(`[data-focus-key="${key}"]`);

describe('using a part as the building', () => {
  it('is offered on every part that stands in a mapped building, even when it cannot be split off', () => {
    start();
    const [base, wide, tower] = list();
    check('the wide part cannot be split off', !api.composeCanReshape(wide));
    check('the tower cannot be split off either', !api.composeCanReshape(tower));
    check('both can be used as the building', api.composeCanStandAlone(wide) && api.composeCanStandAlone(tower));
    check('the base is not a part, so it cannot', !api.composeCanStandAlone(base));
  });

  it('turns the wide part into the building, with what stands on it, and the base can be taken back', () => {
    const panel = start();
    const button = [...row(panel, 'G').querySelectorAll('button')].find((b) => /Use it as the building/.test(b.title));
    check('the card of the part has the button', Boolean(button));
    button.click();
    check('the base is left out', C.mode.get('B') === 'ignore');
    check('the part is mapped, and so is the tower on it', api.composePartState('G') === 'in' && api.composePartState('Y') === 'in');
    const plan = api.composePlan(ctx);
    check('one building with the outline of the part', plan.ok && plan.buildings.length === 1 && Math.abs(api.ringArea(plan.buildings[0].outline.ring) - list()[1].area) < 1);
    check('the tower is a part of it', plan.buildings[0].parts.some((part) => part.item.key === 'Y'));
    api.composeSetBase('B', true);
    check('the base can be taken back', api.composePartState('G') === 'in' && C.mode.get('B') === 'in');
  });

  it('turns the tower into the building, leaving out everything it stands on, with no hole made anywhere', () => {
    const panel = start();
    const button = [...row(panel, 'Y').querySelectorAll('button')].find((b) => /Use it as the building/.test(b.title));
    button.click();
    check('the base and the wide part are left out', C.mode.get('B') === 'ignore' && api.composePartState('G') === 'out');
    const plan = api.composePlan(ctx);
    check('one building with the outline of the tower', plan.ok && plan.buildings.length === 1 && Math.abs(api.ringArea(plan.buildings[0].outline.ring) - list()[2].area) < 1);
    check('nothing was cut out', plan.cut.length === 0);
  });

  it('still shows the dimmed split button, with the reason, on a part that cannot be split off', () => {
    const panel = start();
    ['G', 'Y'].forEach((key) => {
      const refused = [...row(panel, key).querySelectorAll('button')].find((b) => /not against the edge/.test(b.title));
      check(`${key} has a dimmed button`, Boolean(refused) && refused.getAttribute('aria-disabled') === 'true');
    });
  });
});

// The same base and wide part, with a tower on the wide part that reaches its edge.
const withEdgeTower = () => [
  footprint('B', 'A101', 4, [2, 3, 20, 10]),
  footprint('G', 'A103', 6, [2, 3.5, 20, 9]),
  footprint('E', 'A104', 9, [14, 6, 8, 4]),
];

describe('a part used as the building', () => {
  it('is where the building starts, so what stands on it can be cut out of it', () => {
    api.composeInit(point(12, 8), withEdgeTower(), withEdgeTower());
    api.composeOpen();
    cancelAnimationFrame(C.frame);
    const [, g, e] = withEdgeTower();
    api.composeStandAlone('G');
    check('the building starts at the wide part', api.composeBuildingRoot('E') === 'G');
    check('the tower can be cut out of it', api.composeCanReshape(e));
    api.composeSetPart('E', 'cut');
    const plan = api.composePlan(ctx);
    check('one building, the wide part without the tower', plan.ok && plan.buildings.length === 1 && Math.abs(api.ringArea(plan.buildings[0].outline.ring) - (g.area - e.area)) < 1);
    check('the tower is listed as cut out', plan.cut.some((item) => item.key === 'E'));
  });
});
