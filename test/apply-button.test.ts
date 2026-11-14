// @ts-nocheck
import { describe, it, vi } from 'vitest';
import { api } from './api';
import { check, mkctx } from './helpers';

// The round apply button on the map: it applies the plan, and the pointer events that start on it never reach the editor.

vi.mock('../src/editor/context.js', () => ({ getContext: () => globalThis.__ctx, installContextHook: () => {} }));

const LON = -43.2;
const LAT = -22.9;
const COS = Math.cos((LAT * Math.PI) / 180);
const METERS = 111320;
const point = (x, y) => [LON + (x * 2) / (METERS * COS), LAT - (y * 2) / 110540];

function footprint(key, code, height, [x, y, w, h]) {
  const ring = [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h), point(x, y)];
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return { key, props: { ALTURA: height, Tipo: code }, ring, bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], area: api.ringArea(ring), code, distance: 0 };
}

const list = () => [footprint('A', 'A101', 9, [2, 3, 18, 14]), footprint('P1', 'A103', 12, [6, 3, 10, 7])];
const EVENTS = ['pointermove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'];

/** A map of 600 by 400 pixels, at 4 pixels to the meter, with the editor context over it. */
function start() {
  const map = document.createElement('div');
  map.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400 });
  document.body.appendChild(map);
  const ctx = mkctx();
  const px = (p) => [(p[0] - LON) * METERS * COS * 2, -(p[1] - LAT) * 110540 * 2];
  ctx.project = px;
  ctx.projection = { invert: ([x, y]) => [LON + x / 2 / (METERS * COS), LAT - y / 2 / 110540] };
  ctx.mapNode = () => map;
  globalThis.__ctx = ctx;
  const seen = [];
  EVENTS.forEach((type) => map.addEventListener(type, () => seen.push(type)));
  api.composeInit(point(10, 10), list(), list());
  api.composeOpen();
  cancelAnimationFrame(api.compose.frame);
  api.composeDraw();
  cancelAnimationFrame(api.compose.frame);
  return { ctx, map, seen };
}

const fire = (map, type, x, y) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  map.dispatchEvent(event);
  return event;
};

describe('apply button on the map', () => {
  EVENTS.forEach((type) => document.addEventListener(type, api.composeOnPointer, true));

  it('is drawn next to the label of the main building, green when the plan can be applied', () => {
    const { map } = start();
    const spot = api.compose.apply;
    check('it has a place on the screen', spot && spot.radius > 0);
    const disc = [...document.querySelectorAll('#building-picker-overlay circle')].find((node) => node.getAttribute('fill') === '#30d158');
    check('a green disc is drawn', Boolean(disc));
    check('it sits inside the map', spot.x > 0 && spot.x < 600 && spot.y > 0 && spot.y < 400);
    map.remove();
  });

  it('applies on a click and stops every pointer event that starts on it', () => {
    const { ctx, map, seen } = start();
    const { x, y } = api.compose.apply;
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach((type) => check(`${type} is stopped`, fire(map, type, x, y).defaultPrevented));
    check('the editor saw none of them', seen.length === 0);
    check('nothing is applied before the click', api.compose.open);
    fire(map, 'click', x, y);
    check('the editor did not see the click either', seen.length === 0);
    check('the panel is closed', !api.compose.open);
    check('the building is added', ctx.history().intersects().some((entity) => entity.type === 'way' && entity.tags.building));
    map.remove();
  });

  it('lets the clicks elsewhere on the map through, and shows the pointer over it', () => {
    const { ctx, map, seen } = start();
    fire(map, 'click', 580, 380);
    check('a click away from the button reaches the editor', seen.includes('click') && api.compose.open);
    const { x, y } = api.compose.apply;
    fire(map, 'pointermove', x, y);
    check('the cursor is a pointer over the button', document.documentElement.classList.contains('building-picker-toggle') && api.compose.applyHover);
    fire(map, 'pointermove', 580, 380);
    check('and back to normal away from it', !document.documentElement.classList.contains('building-picker-toggle') && !api.compose.applyHover);
    check('nothing was added', !ctx.history().intersects().some((entity) => entity.type === 'way'));
    map.remove();
  });

  it('is not drawn when nothing is mapped, so there is nothing to click', () => {
    const { map } = start();
    api.composeSetBase('A', false);
    api.composeSetPart('P1', 'out');
    api.composeRefresh();
    cancelAnimationFrame(api.compose.frame);
    api.composeDraw();
    cancelAnimationFrame(api.compose.frame);
    check('no button', api.compose.apply === null);
    map.remove();
  });
});
