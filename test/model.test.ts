// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { check, mkctx } from './helpers';

// The building model of the compose panel on footprints drawn for the purpose, the same cases as the design mock:
// a base with a roof part that carries a tower, joined bases, a courtyard, and a lot with the building on it.
// Nothing here depends on the city data.

const LON = -43.2;
const LAT = -22.9;
const COS = Math.cos((LAT * Math.PI) / 180);
const CELL = 2;
const point = (x, y) => [LON + (x * CELL) / (111320 * COS), LAT - (y * CELL) / 110540];

/** A footprint as a rectangle on a grid of cells, y growing downwards as on screen. */
function footprint(key, code, height, [x, y, w, h]) {
  const ring = [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h), point(x, y)];
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return {
    key,
    props: { ALTURA: height, Tipo: code },
    ring,
    bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    area: api.ringArea(ring),
    code,
    distance: 0,
  };
}

const C = api.compose;
const ctx = mkctx();
const area = (ring) => api.ringArea(ring);
const near = (a, b, tolerance = 0.02) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * tolerance);

function open(list) {
  api.composeInit(point(10, 10), list, list);
  C.open = true;
  return Object.fromEntries(list.map((item) => [item.key, item]));
}

const NEST = () => [
  footprint('A', 'A101', 9, [2, 3, 18, 14]),
  footprint('P1', 'A103', 12, [6, 3, 10, 7]),
  footprint('P2', 'A103', 18, [12, 3, 4, 4]),
  footprint('P3', 'A103', 5, [2, 13, 5, 4]),
  footprint('P4', 'A103', 13, [9, 5, 2, 2]),
  footprint('N', 'A101', 7, [20, 5, 3, 6]),
];

describe('building model', () => {
  it('knows what stands on what', () => {
    const f = open(NEST());
    check('the roof part stands on the base', C.parent.get('P1') === 'A');
    check('the tower stands on the roof part, not on the base', C.parent.get('P2') === 'P1');
    check('the lantern stands on the roof part', C.parent.get('P4') === 'P1');
    check('the porch stands on the base', C.parent.get('P3') === 'A');
    check('a base has no parent', !C.parent.has('A') && !C.parent.has('N'));
    check('the nearby base joins by touching, with no parts of its own', C.bases.find((b) => b.item.key === 'N').parts.length === 0);
    const plan = api.composePlan(ctx);
    check('by default the clicked base and its parts are one building', plan.ok && plan.buildings.length === 1 && plan.buildings[0].number === 1 && plan.buildings[0].main);
    check('the nearby base is not mapped', !plan.owner.has('N') && plan.ignored.some((i) => i.key === 'N'));
    check('every part of the base is in building one', ['A', 'P1', 'P2', 'P3', 'P4'].every((k) => plan.owner.get(k) === 1));
    check('nothing was taken from anything', api.composeLosses().lost.size === 0);
  });

  it('splitting is an action: the part becomes a building and takes what stands on it', () => {
    const f = open(NEST());
    check('a part on the edge of its base can be split', api.composeCanReshape(f.P1));
    api.composeSplit('P1');
    check('it is a split, not a state it can leave', api.composePartState('P1') === 'split');
    const plan = api.composePlan(ctx);
    check('two buildings, the second one for the roof part', plan.ok && plan.buildings.length === 2 && plan.buildings[1].number === 2 && !plan.buildings[1].main);
    check('the roof part and what stands on it are building two', plan.owner.get('P1') === 2 && plan.owner.get('P2') === 2 && plan.owner.get('P4') === 2);
    check('the porch stays in the main building', plan.owner.get('P3') === 1 && plan.owner.get('A') === 1);
    check('the main building lost the area of the roof part', near(area(plan.buildings[0].outline.ring), f.A.area - f.P1.area));
    check('the split building has the shape of the roof part', near(area(plan.buildings[1].outline.ring), f.P1.area));
    const losses = api.composeLosses();
    check('the base lost the area of the roof part', near(losses.lost.get('A'), f.P1.area));
    check('what was taken is not counted twice', !losses.lost.has('P1'));
    api.composeUnsplit('P1', 'in');
    check('undoing the split puts it back in the building', api.composePartState('P1') === 'in' && api.composePlan(ctx).buildings.length === 1);
  });

  it('the rules of a split part are measured against the building it became', () => {
    const f = open(NEST());
    check('before the split the tower is on the edge of the base too', api.composeCanReshape(f.P2));
    api.composeSplit('P1');
    check('the tower can still be cut, now against the roof part', api.composeCanReshape(f.P2));
    check('a lantern in the middle of the roof part cannot be split or cut', !api.composeCanReshape(f.P4));
    api.composeSetPart('P2', 'cut');
    const plan = api.composePlan(ctx);
    check('the tower is cut out of the building it is in', plan.ok && plan.cut.some((i) => i.key === 'P2') && !plan.owner.has('P2'));
    check('the split building lost the tower, the main building lost only the roof part', near(area(plan.buildings[1].outline.ring), f.P1.area - f.P2.area));
    const losses = api.composeLosses();
    check('the roof part is shown with the area of the tower taken', near(losses.lost.get('P1'), f.P2.area));
    check('the base is shown with the roof part taken, and not the tower', near(losses.lost.get('A'), f.P1.area));
  });

  it('splits the tower alone and the main building keeps the roof part', () => {
    const f = open(NEST());
    api.composeSplit('P2');
    const plan = api.composePlan(ctx);
    check('two buildings, the tower is the second', plan.ok && plan.buildings.length === 2 && plan.owner.get('P2') === 2);
    check('the roof part stays in the main building', plan.owner.get('P1') === 1);
    check('the main building lost the area of the tower', near(area(plan.buildings[0].outline.ring), f.A.area - f.P2.area));
    check('both the base and the roof part were taken from', near(api.composeLosses().lost.get('A'), f.P2.area) && near(api.composeLosses().lost.get('P1'), f.P2.area));
  });

  it('numbers the buildings in the order of the list, the same way the plan does', () => {
    open(NEST());
    api.composeSplit('P3');
    api.composeSplit('P1');
    const plan = api.composePlan(ctx);
    check('three buildings', plan.ok && plan.buildings.length === 3);
    check('the numbers of the plan are the ones of the owners', plan.buildings.every((b) => plan.owner.get(b.bases[0].key) === b.number));
    check('the numbers are one, two and three', plan.buildings.map((b) => b.number).sort().join() === '1,2,3');
  });

  it('a cut is only a way of being left out', () => {
    const f = open(NEST());
    api.composeSetPart('P3', 'cut');
    check('the porch is cut out of the main building', api.composePartState('P3') === 'cut' && api.composePlan(ctx).cut.length === 1);
    api.composeSetPart('P3', 'out');
    const plan = api.composePlan(ctx);
    check('left out without the cut keeps the whole outline', near(area(plan.buildings[0].outline.ring), f.A.area) && !plan.cut.length);
    api.composeSetPart('P3', 'in');
    check('and back in it is a part of the building again', api.composePartState('P3') === 'in');
  });

  it('a part in the middle has no split and no cut', () => {
    const f = open(NEST());
    check('the lantern, inside the roof part, cannot be reshaped', !api.composeCanReshape(f.P4));
    check('a part of a base that is left out cannot be reshaped either', (api.composeSetBase('A', false), !api.composeCanReshape(f.P3)));
  });

  it('a split cannot outlive the building it was split from', () => {
    open(NEST());
    api.composeSplit('P1');
    api.composeSetBase('A', false);
    check('with the base out the split part is simply mapped, and it becomes the building', api.composePartState('P1') === 'in');
    const plan = api.composePlan(ctx);
    check('the building is the roof part, with the tower and the lantern in it', plan.ok && plan.buildings.length === 1 && plan.owner.get('P1') === 1 && plan.owner.get('P2') === 1 && !plan.owner.has('A'));
  });

  it('the nearby base only joins', () => {
    const f = open(NEST());
    api.composeSetBase('N', true);
    const plan = api.composePlan(ctx);
    check('one building made of both bases', plan.ok && plan.buildings.length === 1 && plan.owner.get('N') === 1);
    check('the outline is the two bases together', near(area(plan.buildings[0].outline.ring), f.A.area + f.N.area));
    check('the option to merge them is offered', plan.unionInfo.shown);
    check('there is no state that makes a nearby base a building of its own', ![...C.mode.values()].some((mode) => mode !== 'in' && mode !== 'ignore'));
  });

  it('bases that do not touch cannot be one building', () => {
    open([footprint('A', 'A101', 9, [2, 3, 8, 8]), footprint('B', 'A101', 9, [14, 3, 8, 8])]);
    api.composeSetBase('A', true);
    api.composeSetBase('B', true);
    const plan = api.composePlan(ctx);
    check('no plan and a note that says what to do', !plan.ok && !plan.buildings.length && /do not touch/.test(plan.notes.join(' ')) && /Leave one of them out/.test(plan.notes.join(' ')));
  });

  it('bases around a courtyard leave a hole that can be kept or filled', () => {
    const f = open([
      footprint('T', 'A101', 8, [5, 3, 16, 4]),
      footprint('L', 'A101', 6, [5, 7, 4, 6]),
      footprint('R', 'A101', 6, [17, 7, 4, 6]),
      footprint('B', 'A101', 8, [5, 13, 16, 4]),
    ]);
    ['T', 'L', 'R', 'B'].forEach((k) => api.composeSetBase(k, true));
    let plan = api.composePlan(ctx);
    check('the outline keeps the hole by default', plan.ok && plan.buildings[0].outline.holes.length === 1 && plan.unionInfo.holes.length === 1);
    C.keepHoles = false;
    plan = api.composePlan(ctx);
    const total = ['T', 'L', 'R', 'B'].reduce((sum, k) => sum + f[k].area, 0);
    check('filled in, the outline has no hole and the option is still known', plan.ok && plan.buildings[0].outline.holes.length === 0 && plan.unionInfo.holes.length === 1);
    check('and it is bigger by the courtyard', area(plan.buildings[0].outline.ring) > total);
    C.keepHoles = true;
    api.composeSetBase('R', false);
    plan = api.composePlan(ctx);
    check('with one wall left out the ring is open and there is no hole', plan.ok && plan.buildings[0].outline.holes.length === 0 && !plan.unionInfo.holes.length);
  });

  it('a lot drawn as a base: leave it out and the building becomes the outline', () => {
    const f = open([
      footprint('LOT', 'A101', 0, [3, 3, 20, 14]),
      footprint('H', 'A103', 6.4, [8, 6, 9, 7]),
      footprint('S', 'A103', 3, [19, 13, 4, 4]),
    ]);
    api.composeSetBase('LOT', false);
    api.composeSetPart('H', 'in');
    const plan = api.composePlan(ctx);
    check('the building on the lot is the only building and its own outline', plan.ok && plan.buildings.length === 1 && near(area(plan.buildings[0].outline.ring), f.H.area));
    check('the shed, which nobody chose, is not mapped', !plan.owner.has('S'));
    check('the shed is a part on the edge of the lot but the lot is out, so it cannot be split', !api.composeCanReshape(f.S));
    api.composeSetBase('LOT', true);
    api.composeSetPart('H', 'out');
    check('with the lot back in the shed can be split off', api.composeCanReshape(f.S));
  });

  it('the switch of a card maps a footprint or leaves it out', () => {
    const f = open(NEST());
    api.composeToggle(f.P3);
    check('a part that is in goes out', api.composePartState('P3') === 'out');
    api.composeToggle(f.P3);
    check('and a part that is out goes in', api.composePartState('P3') === 'in');
    api.composeSplit('P1');
    api.composeToggle(f.P1);
    check('a part that was split goes back to a part, left out', api.composePartState('P1') === 'out' && !C.split.has('P1'));
    api.composeToggle(f.N);
    check('a base is joined', C.mode.get('N') === 'in');
  });
});

// The panel on the same footprints, checked against what the mock shows.

const BLUE = 'rgb(77, 163, 255)';
const GREEN = 'rgb(47, 211, 160)';
const PINK = 'rgb(255, 159, 208)';
const GREY = 'rgb(142, 152, 166)';

function render() {
  C.plan = api.composePlan(ctx);
  api.composeEnsureUi();
  api.composeRender();
  return document.getElementById('building-picker-panel');
}
const rowOf = (panel, key) => panel.querySelector('[data-focus-key="' + key + '"]');
const order = (panel) => [...panel.querySelectorAll('[data-focus-key]')].map((row) => row.getAttribute('data-focus-key'));
const radios = (row) => [...row.querySelectorAll('[role="radio"]')].map((b) => b.title);
const action = (row, start) => [...row.querySelectorAll('button')].find((b) => b.title.startsWith(start));
const depth = (row) => Number.parseInt(row.style.marginLeft, 10) / 16;

describe('panel as in the mock', () => {
  it('lists the footprints as a tree with one card each', () => {
    open(NEST());
    const panel = render();
    check('the title and the three parts of the panel', /Building picker/.test(panel.textContent) && panel.querySelector('[data-body]') && panel.lastElementChild.querySelector('button'));
    check('the footprints come in the order of the tree, then the nearby base', order(panel).join() === 'A,P3,P1,P4,P2,N');
    check('a part is one level deeper than what it stands on', depth(rowOf(panel, 'A')) === 0 && depth(rowOf(panel, 'P1')) === 1 && depth(rowOf(panel, 'P2')) === 2);
    check('a heading for the nearby footprints', /Nearby, to join the building/.test(panel.textContent));
    check('the sub line is the code and the kind', /A101, base/.test(rowOf(panel, 'A').textContent) && /A103, part/.test(rowOf(panel, 'P1').textContent));
    check('every card has a drawing of its footprint', order(panel).every((k) => rowOf(panel, k).querySelector('svg path')));
    check('the title of a card never loses the area: it can wrap but is not cut', order(panel).every((k) => { const b = rowOf(panel, k).querySelector('b'); return b.style.textOverflow !== 'ellipsis' && /m²$/.test(b.textContent.trim()); }));
    check('a card is a switch and says so', /Click the card to leave it out/.test(rowOf(panel, 'P1').title) && /Click the card to map it/.test(rowOf(panel, 'N').title));
  });

  it('the stripe and the drawing carry the color of the building', () => {
    open(NEST());
    const panel = render();
    check('a footprint in the main building has a blue stripe', rowOf(panel, 'A').style.borderLeft.includes(BLUE) && rowOf(panel, 'P1').style.borderLeft.includes(BLUE));
    check('one that is not mapped has a grey stripe and a quiet card', rowOf(panel, 'N').style.borderLeft.includes(GREY) && rowOf(panel, 'N').style.opacity === '0.7');
    check('a mapped card is not quiet', rowOf(panel, 'A').style.opacity === '1');
    check('the drawing of an unmapped footprint is dashed', rowOf(panel, 'N').querySelector('svg path').getAttribute('stroke-dasharray'));
  });

  it('shows the icons that apply to each footprint, and nothing else', () => {
    open(NEST());
    const panel = render();
    check('a base is in or out', radios(rowOf(panel, 'A')).join('|') === 'In the building|Leave out');
    check('a nearby base is in or out, never a building of its own', radios(rowOf(panel, 'N')).join('|') === 'In the building|Leave out');
    check('a part on the edge can also be cut out', radios(rowOf(panel, 'P3')).length === 3 && /cut it out of the outline/.test(radios(rowOf(panel, 'P3'))[2]));
    check('and it has the split button, dashed and in the color of the next building', action(rowOf(panel, 'P3'), 'Split off') && action(rowOf(panel, 'P3'), 'Split off').style.border.includes('dashed') && action(rowOf(panel, 'P3'), 'Split off').style.border.includes(GREEN));
    check('a part in the middle has two icons and no split', radios(rowOf(panel, 'P4')).length === 2 && !action(rowOf(panel, 'P4'), 'Split off'));
    check('splitting is not among the states', !radios(rowOf(panel, 'P3')).some((t) => /Split/.test(t)));
  });

  it('a part that was split off is a building and moves up', () => {
    const f = open(NEST());
    api.composeSplit('P1');
    const panel = render();
    check('it leaves the list of what it stood on, and sits at the top with what stands on it', order(panel).join() === 'A,P3,P1,P4,P2,N');
    check('its card is at the top level, and what stands on it one level deeper', depth(rowOf(panel, 'P1')) === 0 && depth(rowOf(panel, 'P2')) === 1 && depth(rowOf(panel, 'P4')) === 1);
    check('it has the stripe of building two, and so have its parts', rowOf(panel, 'P1').style.borderLeft.includes(GREEN) && rowOf(panel, 'P2').style.borderLeft.includes(GREEN));
    check('the sub line says it is a building now', /A103, building/.test(rowOf(panel, 'P1').textContent));
    check('it has no states, only the way back', radios(rowOf(panel, 'P1')).length === 0 && action(rowOf(panel, 'P1'), 'Back to a part'));
    check('what stands on it can be split again, toward the next building', action(rowOf(panel, 'P2'), 'Split off').style.border.includes(PINK));
    check('the base shows the area it had struck through and the area it has', rowOf(panel, 'A').querySelector('s') && rowOf(panel, 'A').querySelector('s').textContent === String(Math.round(f.A.area)) && rowOf(panel, 'A').textContent.includes(String(Math.round(f.A.area - f.P1.area))));
    check('a footprint that lost nothing shows one area', !rowOf(panel, 'P3').querySelector('s') && !rowOf(panel, 'P1').querySelector('s'));
  });

  it('says nothing that the card already says', () => {
    open(NEST());
    api.composeSplit('P1');
    api.composeSetPart('P3', 'cut');
    const panel = render();
    check('no sentence about moving up or about what a building loses', !/Moved up|loses|Cut from|Not mapped|Mapped as the building/.test(panel.textContent));
    check('the cut part has a red stripe and the cut icon chosen', rowOf(panel, 'P3').style.borderLeft.includes('rgb(255, 69, 58)') && [...rowOf(panel, 'P3').querySelectorAll('[aria-checked="true"]')].some((b) => /cut it out/.test(b.title)));
  });

  it('the footer says what will be made, in the colors of the buildings', () => {
    open(NEST());
    api.composeSplit('P1');
    const panel = render();
    const footer = panel.lastElementChild;
    check('the footer is not inside the part that scrolls', !panel.querySelector('[data-body]').contains(footer));
    check('one line for each building, with its name in its color', /Main building/.test(footer.textContent) && /Split off/.test(footer.textContent));
    const names = [...footer.querySelectorAll('b')];
    check('blue for the main building and green for the split', names[0].style.color === BLUE && names[1].style.color === GREEN);
    check('the apply button says how many', /Apply 2 buildings/.test(footer.textContent));
    check('the lines have area, height and parts', /m² · [\d.]+ m · \d+ parts?|no parts/.test(footer.textContent));
  });

  it('shows the options as chips and the courtyard one when there is a hole', () => {
    open(NEST());
    let panel = render();
    const chips = () => [...panel.querySelectorAll('[aria-pressed]')].map((b) => b.textContent);
    check('one building and tags are always offered', chips().includes('One building, no parts') && chips().includes('Address, name, levels'));
    check('merge and courtyard are not, and the panel says when they appear', !chips().includes('Merge bases') && !chips().includes('Keep courtyard as a hole') && /More options appear when two bases join or when bases close in a courtyard\./.test(panel.textContent));
    open([footprint('T', 'A101', 8, [5, 3, 16, 4]), footprint('L', 'A101', 6, [5, 7, 4, 6]), footprint('R', 'A101', 6, [17, 7, 4, 6]), footprint('B', 'A101', 8, [5, 13, 16, 4])]);
    ['T', 'L', 'R', 'B'].forEach((k) => api.composeSetBase(k, true));
    panel = render();
    check('joined bases offer to merge them, and a courtyard offers to keep or fill it', chips().includes('Merge bases') && chips().includes('Keep courtyard as a hole'));
    check('the footer says the building has a hole', /1 hole/.test(panel.lastElementChild.textContent));
    check('no warning sentence about a multipolygon', !/multipolygon/.test(panel.textContent));
  });

  it('puts the warnings that stop Apply in the footer', () => {
    open([footprint('A', 'A101', 9, [2, 3, 8, 8]), footprint('B', 'A101', 9, [14, 3, 8, 8])]);
    api.composeSetBase('A', true);
    api.composeSetBase('B', true);
    const panel = render();
    const footer = panel.lastElementChild;
    check('the warning is in the footer and Apply is off', /do not touch/.test(footer.textContent) && !/do not touch/.test(panel.querySelector('[data-body]').textContent) && [...footer.querySelectorAll('button')].find((b) => /Nothing to apply/.test(b.textContent)).disabled);
  });
});
