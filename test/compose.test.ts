// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { VERSION } from '../src/config';
import { around as aroundIn, check, mkctx, readFeatures, toCandidates } from './helpers';

// The compose panel on real footprints: merged bases, roof pieces, updating, promoting and splitting.

describe('compose panel', () => {
  const all = toCandidates(readFeatures('footprints.json'));
  const around = (loc, r) => aroundIn(all, loc, r);
  const C = api.compose;

  function show(ctx) {
    const ways = Object.values(ctx.g.entities).filter((e) => e && e.type === 'way');
    console.log('  ways', ways.map((x) => (x.tags['building:part'] ? 'part=' + x.tags['building:part'] : 'bld') + ' ' + (x.tags.height || '-') + (x.tags.min_height ? '/' + x.tags.min_height : '') + ' n' + (x.nodes.length - 1)).join(' | '), 'missing', ways.reduce((s, x) => s + x.nodes.filter((i) => !ctx.g.hasEntity(i)).length, 0));
    return ways;
  }
  function dump(plan) {
    console.log('  plan ok', plan.ok, 'notes', plan.notes.join(' / '), 'ignored', plan.ignored.length);
    plan.buildings.forEach((b) => console.log('   outline', b.outline.tags.height, 'ground', b.ground && b.ground.tags.height, 'parts', b.parts.map((p) => p.role + ':' + p.item.code + ':' + p.tags.height + (p.tags.min_height ? '/' + p.tags.min_height : '') + ':' + p.tags['building:part']).join(','), 'existing', b.existing && b.existing.action));
  }

  // Two neighbouring bases that share a wall and carry roof pieces that touch across it.
  const bases = all.filter((c) => c.code === 'A101' && c.area > 150);
  let found = null;
  for (let i = 0; i < bases.length && !found; i++) {
    for (let j = i + 1; j < bases.length && !found; j++) {
      const a = bases[i], b = bases[j];
      if (a.bounds[0] > b.bounds[2] + 1e-5 || b.bounds[0] > a.bounds[2] + 1e-5 || a.bounds[1] > b.bounds[3] + 1e-5 || b.bounds[1] > a.bounds[3] + 1e-5) continue;
      if (!api.ringUnion(a.ring, b.ring)) continue;
      const loc = [(a.ring[0][0] + b.ring[0][0]) / 2, (a.ring[0][1] + b.ring[0][1]) / 2];
      const cands0 = around(loc, 40);
      api.composeInit(loc, cands0, cands0.filter((c) => c.key === a.key));
      const ea = C.bases.find((x) => x.item.key === a.key), eb = C.bases.find((x) => x.item.key === b.key);
      if (!ea || !eb) continue;
      const g = C.groups.find((g) => g.keys.some((k) => ea.parts.some((p) => p.key === k)) && g.keys.some((k) => eb.parts.some((p) => p.key === k)));
      if (g) found = { a, b, loc, g };
    }
  }
  const cands = found && around(found.loc, 40);
  const initFound = () => {
    api.composeInit(found.loc, cands, cands.filter((c) => c.key === found.a.key));
    C.open = true;
  };
  let ctx = mkctx();
  let plan;

  it('finds a pair of bases to work with', () => {
    console.log('found', found && found.loc, found && found.g.heights);
    check('a pair of bases with roof pieces across the wall exists in the data', Boolean(found));
  });

  it('merges two bases into one body and applies it', () => {
    initFound();
    C.mode.set(found.a.key, 'in'); C.mode.set(found.b.key, 'in');
    console.log('bases in', C.bases.filter((b) => C.mode.get(b.item.key) === 'in').map((b) => b.item.props.ALTURA.toFixed(1) + ' parts ' + b.parts.map((p) => p.code + ' ' + p.props.ALTURA.toFixed(1)).join('+')).join(' | '));
    plan = api.composePlan(ctx); dump(plan);
    check('plan ok with two bases merged', plan.ok);
    check('union body is ground', plan.buildings[0].ground && plan.buildings[0].ground.item.virtual);
    const gi = plan.groupInfo.get(found.g.id); console.log('group info', JSON.stringify(gi), 'on', C.groupOn.get(found.g.id));
    // piece merge off
    C.groupOn.set(found.g.id, false); plan = api.composePlan(ctx); console.log('-- groups off'); dump(plan);
    C.groupOn.set(found.g.id, true);
    C.unionBases = false; plan = api.composePlan(ctx); console.log('-- bases not merged'); dump(plan);
    C.unionBases = true; C.flat = true; plan = api.composePlan(ctx); console.log('-- flat'); dump(plan); C.flat = false;
    plan = api.composePlan(ctx);
    api.composeApply(ctx); const ways = show(ctx);
    check('no missing nodes', ways.every((x) => x.nodes.every((i) => ctx.g.hasEntity(i))));
    const out = ways.find((x) => x.tags.building); const tallest = Math.max(...ways.filter((x) => x.tags['building:part']).map((x) => Number(x.tags.height || 0)));
    check('outline height equals tallest part', Number(out.tags.height) === tallest);
  });

  it('updates the building that now exists', () => {
    // second pass over the same place: the building now exists
    const count = () => Object.values(ctx.g.entities).filter((e) => e && e.type === 'way').length;
    const before = count();
    initFound();
    C.mode.set(found.a.key, 'in'); C.mode.set(found.b.key, 'in'); C.groupOn.set(found.g.id, true);
    plan = api.composePlan(ctx); dump(plan);
    check('existing building found, default is update', plan.buildings[0].existing && plan.buildings[0].existing.action === 'update');
    api.composeApply(ctx);
    console.log('ways before', before, 'after update without removing', count());
    check('update does not duplicate parts', count() === before);
    initFound();
    C.mode.set(found.a.key, 'in'); C.mode.set(found.b.key, 'in'); C.groupOn.set(found.g.id, true); C.removeParts = true;
    api.composeApply(ctx);
    console.log('after update removing parts', count());
    check('update with removal keeps the same count', count() === before);
    const ways2 = Object.values(ctx.g.entities).filter((e) => e && e.type === 'way');
    check('no missing nodes after second passes', ways2.every((x) => x.nodes.every((i) => ctx.g.hasEntity(i))));
  });

  it('renders the panel from the plan with styles set through the CSSOM only', () => {
    initFound();
    C.mode.set(found.a.key, 'in'); C.mode.set(found.b.key, 'in');
    ctx = mkctx(); api.composeEnsureUi(); C.plan = api.composePlan(ctx); api.composeRender();
    const panel = document.getElementById('building-picker-panel');
    console.log(panel.textContent.replace(/\s+/g, ' ').slice(0, 900));
    const versionLabel = new RegExp('Building picker ' + VERSION.replace(/\./g, '\\.'));
    check('panel shows version, heights and merge controls', versionLabel.test(panel.textContent) && /Merge bases/.test(panel.textContent) && /Merge 2 roof pieces/.test(panel.textContent) && /10\.1 m/.test(panel.textContent));
    check('footprints are drawn as shapes in the panel', panel.querySelectorAll('svg path[d]').length >= 2);
    check('the summary uses no tag names', !/street=|housenumber=|building:levels=/.test(panel.textContent));
    check('the footer with the apply button is outside the scrolling body', !panel.querySelector('[data-body]').contains(Array.from(panel.querySelectorAll('button')).find((b) => /^Apply \d+ building/.test(b.textContent))));
    check('nothing in the panel folds', !panel.querySelector('[aria-expanded]'));
    const rowKey = C.bases[0].item.key;
    const row = panel.querySelector('[data-focus-key="' + rowKey + '"]');
    const resting = row.style.background;
    row.scrollIntoView = () => {};
    api.composeHighlightRow(rowKey);
    check('the row of a footprint is highlighted from the map', row.style.background !== resting);
    api.composeHighlightRow(null);
    check('the highlight goes away with the cursor', row.style.background === resting);
    check('no style elements were added', document.querySelectorAll('style').length === 0);
    check('panel position set from style object', panel.style.position === 'fixed' && panel.style.display === 'flex');
  });

  it('promotes a part to the building when its base is only the yard', () => {
    initFound();
    const ea = C.bases.find((x) => x.item.key === found.a.key); const target = ea.parts.slice().sort((x, y) => y.area - x.area)[0];
    api.composeTogglePromoted(target.key);
    console.log('promoted', target.code, target.props.ALTURA.toFixed(1), 'bases now', C.bases.map((b) => b.item.code + (b.promoted ? '*' : '') + ':' + C.mode.get(b.item.key)).join(' '));
    ctx = mkctx(); plan = api.composePlan(ctx); dump(plan);
    check('promoted part is the building, yard left out', plan.ok && plan.buildings.length === 1 && Math.abs(api.ringArea(plan.buildings[0].outline.ring) - target.area) < 1);
    api.composeTogglePromoted(target.key);
    check('promotion can be undone', !C.bases.some((b) => b.promoted) && C.bases.find((x) => x.item.key === found.a.key).parts.some((p) => p.key === target.key));
  });

  it('splits a part off as a building of its own', () => {
    // split a part off: base minus part, and the part, as two buildings sharing a wall
    let splitCase = null;
    for (const b of bases) {
      if (splitCase) break;
      const cs = around([b.ring[0][0], b.ring[0][1]], 40); api.composeInit([b.ring[0][0], b.ring[0][1]], cs, cs.filter((c) => c.key === b.key));
      const e = C.bases.find((x) => x.item.key === b.key); if (!e) continue;
      const p = e.parts.find((q) => api.ringDifference(b.ring, q.ring));
      if (p) splitCase = { b, p, cs, loc: [b.ring[0][0], b.ring[0][1]] };
    }
    console.log('split case', splitCase && splitCase.p.code, splitCase && splitCase.p.props.ALTURA.toFixed(1), 'on base', splitCase && splitCase.b.props.ALTURA.toFixed(1));
    api.composeInit(splitCase.loc, splitCase.cs, splitCase.cs.filter((c) => c.key === splitCase.b.key)); C.open = true;
    C.mode.set(splitCase.b.key, 'in'); C.split.add(splitCase.p.key);
    ctx = mkctx(); plan = api.composePlan(ctx); dump(plan);
    check('split gives two buildings', plan.ok && plan.buildings.length === 2);
    check('rest + part areas add up to the base', Math.abs(api.ringArea(plan.buildings[0].outline.ring) + api.ringArea(plan.buildings[1].outline.ring) - splitCase.b.area) < splitCase.b.area * 0.06);
    api.composeApply(ctx); const sw = show(ctx);
    const blds = sw.filter((x) => x.tags.building);
    const shared = blds[0].nodes.filter((n) => blds[1].nodes.includes(n)).length;
    console.log('shared nodes between the two buildings', shared);
    check('two buildings in the graph with a shared wall', blds.length === 2 && shared >= 2);
    check('no missing nodes after split', sw.every((x) => x.nodes.every((i) => ctx.g.hasEntity(i))));
  });
  it('applies shortcuts with one change and never touches the panel state', () => {
    initFound();
    C.mode.set(found.a.key, 'in'); C.mode.set(found.b.key, 'in');
    ctx = mkctx(); plan = api.composePlan(ctx);
    const flat = api.shortcutState(ctx, 'flat', plan);
    check('as one building is available when there are parts', flat.shown && flat.enabled);
    const flatPlan = api.composePlanFor(ctx, 'flat');
    check('the flat shortcut plans buildings without parts', flatPlan.buildings.length > 0 && flatPlan.buildings.every((b) => b.flat && !b.parts.length));
    check('planning a shortcut leaves the panel state alone', C.flat === false && C.tags === true && C.existingAction === null);
    const geometry = api.composePlanFor(ctx, 'geometry');
    const addressKeys = (b) => Object.keys(b.outline.tags).filter((k) => k.startsWith('addr:') || k === 'name' || k === 'building:levels');
    check('geometry only writes no address, name or levels', geometry.buildings.every((b) => addressKeys(b).length === 0));
    const address = api.shortcutState(ctx, 'address', plan);
    check('address only is refused with the reason when nothing is mapped', address.shown && !address.enabled && /No building is mapped/.test(address.reason));
    check('the summary names the count and the missing parts', /building/.test(api.composeSummary(flatPlan)) && /no parts/.test(api.composeSummary(flatPlan)));
  });

  it('applies the address shortcut to a building that already exists, keeping its shape', () => {
    initFound();
    C.mode.set(found.a.key, 'in'); C.mode.set(found.b.key, 'in');
    ctx = mkctx(); api.composeApply(ctx);
    const outlineOf = () => Object.values(ctx.g.entities).find((e) => e && e.type === 'way' && e.tags.building);
    const before = JSON.stringify(outlineOf().nodes);
    initFound();
    C.mode.set(found.a.key, 'in'); C.mode.set(found.b.key, 'in');
    plan = api.composePlan(ctx);
    const state = api.shortcutState(ctx, 'address', plan);
    check('address only is shown for a building that is mapped', state.shown);
    const tagsPlan = api.composePlanFor(ctx, 'address');
    const main = tagsPlan.buildings.find((b) => b.main);
    if (state.enabled) {
      check('the address plan only sets tags', main.existing.action === 'tags');
      api.composeShortcutApply('address');
      check('the shape of the existing building is unchanged', JSON.stringify(outlineOf().nodes) === before);
    } else {
      check('address only explains why it cannot run', Boolean(state.reason));
    }
  });

  it('steps a footprint through the states in the order of the icons', () => {
    initFound();
    const base = C.bases.find((x) => x.item.key === found.a.key);
    const part = base.parts.find((p) => api.partUse(p.code) === 'default') || base.parts[0];
    C.mode.set(base.item.key, 'in');
    const state = () => (C.split.has(part.key) ? 'own' : C.include.has(part.key) ? 'in' : 'out');
    C.include.add(part.key); C.split.delete(part.key);
    const seen = [state()];
    for (let i = 0; i < 3; i++) { api.composeStepFor(part).run(); seen.push(state()); }
    check('a part goes in, own, out and back in', seen.join(',') === 'in,own,out,in');
    const modes = [C.mode.get(base.item.key)];
    for (let i = 0; i < 3; i++) { api.composeStepFor(base.item).run(); modes.push(C.mode.get(base.item.key)); }
    check('a base goes in, apart, ignore and back in', modes.join(',') === 'in,apart,ignore,in');
    C.mode.set(base.item.key, 'ignore');
    const blocked = api.composeStepFor(part);
    check('a part of a left-out base cannot be stepped', blocked.blocked && /left out/.test(blocked.text));
    check('the step says what the click will do', /in the building|own|left out/.test(api.composeStepFor(base.item).text));
  });

  it('cuts a left-out part from the outline of its base', () => {
    let cutCase = null;
    for (const b of bases) {
      if (cutCase) break;
      const cs = around([b.ring[0][0], b.ring[0][1]], 40); api.composeInit([b.ring[0][0], b.ring[0][1]], cs, cs.filter((c) => c.key === b.key));
      const e = C.bases.find((x) => x.item.key === b.key); if (!e) continue;
      const p = e.parts.find((q) => api.ringDifference(b.ring, q.ring));
      if (p) cutCase = { b, p, cs, loc: [b.ring[0][0], b.ring[0][1]] };
    }
    check('a base with an edge part exists', Boolean(cutCase));
    api.composeInit(cutCase.loc, cutCase.cs, cutCase.cs.filter((c) => c.key === cutCase.b.key)); C.open = true;
    C.mode.set(cutCase.b.key, 'in'); C.include.delete(cutCase.p.key);
    ctx = mkctx();
    const whole = api.composePlan(ctx);
    check('left out alone keeps the full outline', Math.abs(api.ringArea(whole.buildings[0].outline.ring) - cutCase.b.area) < 1);
    C.cut.add(cutCase.p.key);
    const cut = api.composePlan(ctx);
    check('cut gives one building without the part', cut.ok && cut.buildings.length === 1 && api.ringArea(cut.buildings[0].outline.ring) < cutCase.b.area - 1);
    check('the cut part is not mapped', cut.ignored.some((i) => i.key === cutCase.p.key));
    api.composeApply(ctx);
    const blds = Object.values(ctx.g.entities).filter((e) => e && e.type === 'way' && e.tags.building);
    check('one building is added', blds.length === 1);
  });
});
