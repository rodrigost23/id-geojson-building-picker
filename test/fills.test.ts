// @ts-nocheck
import { describe, it, vi } from 'vitest';
import { api } from './api';
import { check, mkctx } from './helpers';

// A part that covers almost all of its base, leaving two slivers: nothing can be split off it, so it can become the
// building itself. A part in the middle of a big base keeps the dimmed button with the reason.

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

describe('a part that fills its base', () => {
  it('cannot be split off, and is known to fill the footprint it stands on', () => {
    start();
    const g = list()[1];
    check('the leftover of the base is not one shape', !api.composeCanReshape(g));
    check('the part fills its base', api.composeFillsRoot(g));
    check('the tower on it does not', !api.composeFillsRoot(list()[2]));
  });

  it('offers to use it as the building, and that leaves the base out and the part in with what stands on it', () => {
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

  it('shows the button dimmed, with the reason, on a part that cannot be split off and does not fill its base', () => {
    const panel = start();
    const refused = [...row(panel, 'Y').querySelectorAll('button')].find((b) => /not against the edge/.test(b.title));
    check('the tower has a dimmed button', Boolean(refused) && refused.getAttribute('aria-disabled') === 'true');
    check('and the part that fills its base has none', ![...row(panel, 'G').querySelectorAll('button')].some((b) => /not against the edge/.test(b.title)));
  });
});
