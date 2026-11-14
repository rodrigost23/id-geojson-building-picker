// @ts-nocheck
import { describe, it, vi } from 'vitest';
import { api } from './api';
import { check, mkctx } from './helpers';

// The presets live in the footer, just above Apply. When they go away nothing in the list moves.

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

const list = () => [
  footprint('A', 'A101', 9, [2, 3, 18, 14]),
  footprint('P1', 'A103', 12, [6, 3, 10, 7]),
  footprint('P3', 'A103', 5, [2, 13, 5, 4]),
  footprint('N', 'A101', 7, [20, 5, 3, 6]),
];

function start() {
  const ctx = mkctx();
  ctx.project = (p) => p;
  globalThis.__ctx = ctx;
  api.composeInit(point(10, 10), list(), list());
  api.composeOpen();
  cancelAnimationFrame(api.compose.frame);
  return { ctx, panel: document.getElementById('building-picker-panel') };
}
const footer = (panel) => panel.lastElementChild;
const body = (panel) => panel.querySelector('[data-body]');
const chip = (panel, text) => [...panel.querySelectorAll('[data-presets] button')].find((b) => b.textContent === text);
const keys = (panel) => [...panel.querySelectorAll('[data-focus-key]')].map((row) => row.getAttribute('data-focus-key'));

describe('presets in the footer', () => {
  it('sit above Apply in one compact row, and not in the body', () => {
    const { panel } = start();
    const presets = footer(panel).querySelector('[data-presets]');
    check('the row is in the footer', Boolean(presets));
    check('and right above the buttons Cancel and Apply', presets.nextElementSibling === footer(panel).lastElementChild && /Cancel/.test(footer(panel).lastElementChild.textContent) && /Apply 1 building/.test(footer(panel).lastElementChild.textContent));
    check('the body has no presets and no section for them', !body(panel).querySelector('[data-presets]') && !/Apply in one click/.test(body(panel).textContent));
    check('the first thing in the body is the list of footprints', /^Footprints/.test(body(panel).firstElementChild.textContent));
    check('it offers one building and geometry only, and address only that waits for a building', chip(panel, 'One building') && chip(panel, 'Geometry only') && chip(panel, 'Address only').disabled && !chip(panel, 'Update existing'));
    check('they are chips, small and in one row', presets.style.flexWrap === 'wrap' && presets.querySelectorAll('button').length === 3);
  });

  it('go away when anything changes, and the list does not move', () => {
    const { panel } = start();
    const before = { first: keys(panel)[0], sections: body(panel).children.length, top: body(panel).firstElementChild.textContent.slice(0, 10) };
    api.composeSetPart('P3', 'out');
    api.composeRefresh();
    const after = document.getElementById('building-picker-panel');
    check('the presets are gone', !after.querySelector('[data-presets]'));
    check('the list starts with the same footprint, in the same place', keys(after)[0] === before.first && body(after).firstElementChild.textContent.slice(0, 10) === before.top);
    check('the body has the same sections as before, since nothing was taken out of it', body(after).children.length === before.sections);
    check('what stays in the footer is the summary and the buttons', /Main building/.test(footer(after).textContent) && /Apply 1 building/.test(footer(after).textContent));
    api.composeSetPart('P3', 'in');
    api.composeRefresh();
    check('going back to how it opened brings them back', Boolean(document.getElementById('building-picker-panel').querySelector('[data-presets]')));
  });

  it('preview in the summary and on Apply while hovering, and go back after', () => {
    const { panel } = start();
    const summary = () => footer(panel).firstElementChild.textContent;
    const applyLabel = () => footer(panel).lastElementChild.lastElementChild.textContent;
    check('the summary starts with the parts', /2 parts/.test(summary()));
    chip(panel, 'One building').dispatchEvent(new Event('mouseenter'));
    check('hovering one building shows no parts in the summary', /no parts/.test(summary()) && !/2 parts/.test(summary()));
    check('and the plan the map draws is the preview', api.compose.plan.buildings.every((b) => b.flat));
    check('the state of the panel is not touched by the preview', api.compose.flat === false);
    chip(panel, 'One building').dispatchEvent(new Event('mouseleave'));
    check('leaving puts the summary and the plan back', /2 parts/.test(summary()) && api.compose.plan.buildings.every((b) => !b.flat) && /Apply 1 building/.test(applyLabel()));
  });

  it('a click on a preset applies at once', () => {
    const { ctx, panel } = start();
    chip(panel, 'One building').click();
    const ways = Object.values(ctx.g.entities).filter((e) => e && e.type === 'way');
    check('the building is added without parts', ways.filter((w) => w.tags.building).length === 1 && ways.filter((w) => w.tags['building:part']).length === 0);
    check('and the panel closes', api.compose.open === false);
  });
});
