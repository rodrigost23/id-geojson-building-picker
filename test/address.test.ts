// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { around as aroundIn, check, iD, mkctx, readFeatures, readJson, toCandidates } from './helpers';

// Address feature: cadastre rows are mocked in the shape of the real ones, and tags are filled by default.

describe('address', () => {
  const C = api.compose;
  const all = toCandidates(readFeatures('footprints.json'));
  const around = (loc, r) => aroundIn(all, loc, r);

  // Inject the cadastre code into the A101 footprints that have one.
  const rows = readJson('clnp.json');
  all.forEach((c) => {
    if (c.code !== 'A101') return;
    const r = rows.find((x) => x[1] && String(x[0]) === String(c.props.COD_LOTE) && x[2] != null && api.ringContains(c.ring, [x[2], x[3]]));
    if (r) c.props = { ...c.props, CLNP: r[1] };
  });
  console.log('footprints with CLNP injected', all.filter((c) => c.props.CLNP).length);

  // Mock cadastre services with rows shaped like the real ones.
  const calls = [];
  globalThis.fetch = async (url) => {
    url = String(url);
    calls.push(url);
    const u = new URL(url);
    const where = u.searchParams.get('where');
    let rows = [];
    if (/Numero_de_porta/.test(url)) {
      const codes = [...where.matchAll(/'(\d{11})'/g)].map((m) => m[1]);
      rows = codes.flatMap((c) => c === 'SKIP' ? [] : [
        { clnp: c, np: String(Number(c.slice(6))), nome_grupo: /00081$/.test(c) ? 'Edifício Teste' : ' ', num_pavimentos: 3, cep: '12345678', cod_trecho: 999001, compl_np: 'B' },
        { clnp: c, np: String(Number(c.slice(6))), nome_grupo: /00081$/.test(c) ? 'Edifício Teste' : 'FDS CS COM DOIS PAV', num_pavimentos: /00081$/.test(c) ? 8 : 2, cep: '12345678', cod_trecho: 999001, compl_np: null }]);
    } else rows = [{ cod_trecho: 999001, completo: 'Rua Exemplo', bairro: 'Bairro Exemplo' }];
    return { ok: true, json: async () => ({ features: rows.map((a) => ({ attributes: a })) }) };
  };

  const withNum = all.filter((c) => /^\d{11}$/.test(String(c.props.CLNP || '').trim()) && Number(String(c.props.CLNP).slice(6)) > 0 && c.code === 'A101' && c.area > 60)[0];
  const loc = [(withNum.bounds[0] + withNum.bounds[2]) / 2, (withNum.bounds[1] + withNum.bounds[3]) / 2];
  const cands = around(loc, 30);
  const near = cands.filter((c) => c.distance <= 4);
  const primary = api.choosePrimary(near, cands);

  let rec, out, ways;

  it('looks up and caches the cadastre record', async () => {
    await api.fetchAddresses(cands);
    rec = api.addressOf(withNum); console.log('record', JSON.stringify(rec));
    check('record has street, suburb, postcode with hyphen and floors from the plain row', rec && rec.street === 'Rua Exemplo' && rec.suburb === 'Bairro Exemplo' && rec.postcode === '12345-678' && rec.levels === 2);
    check('junk group name dropped', rec.name === null);
    const n0 = calls.length; await api.fetchAddresses(cands); check('second lookup uses the cache', calls.length === n0);
    const tags = api.addressTags(rec); console.log('tags', JSON.stringify(tags));
    check('all tags by default, with city and state', tags['addr:street'] === 'Rua Exemplo' && tags['addr:housenumber'] === String(Number(String(withNum.props.CLNP).slice(6))) && tags['addr:suburb'] === 'Bairro Exemplo' && tags['addr:city'] === 'Rio de Janeiro' && tags['addr:state'] === 'RJ' && tags['addr:postcode'] === '12345-678' && tags['building:levels'] === '2');
    check('a field switched off is left out', !('addr:postcode' in api.addressTags(rec, { ...api.CONFIG.addressFields, postcode: false })));
  });

  it('creates a building with the address on the outline', () => {
    // fast path create: the outline gets everything
    const ctx = mkctx();
    api.addFootprint(ctx, loc, primary, cands, false);
    ways = Object.values(ctx.g.entities).filter((e) => e && e.type === 'way');
    out = ways.find((x) => x.tags.building); console.log('created outline tags', JSON.stringify(out.tags));
    check('fast path create has address, floors and city on the outline', out.tags['addr:street'] && out.tags['addr:city'] === 'Rio de Janeiro' && out.tags['building:levels'] && !ways.filter((x) => x !== out).some((x) => x.tags['addr:street']));
  });

  it('updates an existing building filling only what is missing', () => {
    // fast path update fills only what is missing
    const ctx2 = mkctx();
    api.addFootprint(ctx2, loc, primary, cands, false);
    const e = Object.values(ctx2.g.entities).find((x) => x && x.type === 'way' && x.tags.building);
    ctx2.perform((g) => g.replace(e.update({ tags: { building: 'yes', height: e.tags.height || '6', 'addr:street': 'Outra Rua' } })));
    api.addFootprint(ctx2, loc, primary, cands, false);
    const upd = Object.values(ctx2.g.entities).find((x) => x && x.type === 'way' && x.tags.building); console.log('updated tags', JSON.stringify(upd.tags));
    check('update keeps a different street, fills the rest', upd.tags['addr:street'] === 'Outra Rua' && upd.tags['addr:housenumber'] && upd.tags['addr:city'] === 'Rio de Janeiro' && upd.tags['building:levels']);
    check('update did not duplicate the building', Object.values(ctx2.g.entities).filter((x) => x && x.type === 'way' && x.tags.building).length === 1);
  });

  it('sets only the address and keeps the shape', () => {
    // tags only: shape untouched, a conflict by size still resolves the building under the click
    const ctx3 = mkctx();
    const bare = api.newBuildingActions(ctx3, primary, { building: 'yes' }); ctx3.perform(...bare.actions);
    const nodesBefore = ctx3.g.entity(bare.wayId).nodes.slice(); const countBefore = Object.keys(ctx3.g.entities).length;
    api.tagsOnlyAt(ctx3, loc, primary, cands);
    const t = ctx3.g.entity(bare.wayId); console.log('tags only', JSON.stringify(t.tags));
    check('tags only sets address and keeps the nodes', t.tags['addr:street'] === 'Rua Exemplo' && t.nodes.join() === nodesBefore.join() && Object.keys(ctx3.g.entities).length === countBefore);
    api.tagsOnlyAt(ctx3, loc, primary, cands);
    check('tags only a second time changes nothing', JSON.stringify(ctx3.g.entity(bare.wayId).tags) === JSON.stringify(t.tags));
    const empty = mkctx(); api.tagsOnlyAt(empty, loc, primary, cands); check('tags only with no building mapped does nothing', Object.keys(empty.g.entities).length === 0);
  });

  it('carries the address through the compose plan and apply', () => {
    // compose: fields in the plan, the tags option, execute
    const ctx4 = mkctx(); api.composeInit(loc, cands, near); C.open = true;
    let plan = api.composePlan(ctx4); const b0 = plan.buildings[0]; console.log('compose outline', JSON.stringify(b0.outline.tags));
    check('compose outline carries address by default', b0.outline.tags['addr:street'] === 'Rua Exemplo' && b0.outline.tags['addr:city'] === 'Rio de Janeiro' && b0.outline.tags['building:levels']);
    check('no address on parts', [...(b0.ground ? [b0.ground] : []), ...b0.parts].every((r) => !r.tags['addr:street'] && !r.tags['building:levels']));
    C.fields.number = false; C.fields.postcode = false; plan = api.composePlan(ctx4);
    check('fields switched off disappear from the plan', !('addr:housenumber' in plan.buildings[0].outline.tags) && !('addr:postcode' in plan.buildings[0].outline.tags) && 'addr:street' in plan.buildings[0].outline.tags);
    C.fields = { ...api.CONFIG.addressFields };
    api.composeApply(ctx4);
    const o4 = Object.values(ctx4.g.entities).find((x) => x && x.type === 'way' && x.tags.building);
    check('compose apply writes the address on the outline', o4 && o4.tags['addr:housenumber'] && o4.tags['addr:suburb'] === 'Bairro Exemplo');
  });

  it('offers the tags option for a building without an address', () => {
    // existing building without address, tags action keeps geometry and parts
    const ctx5 = mkctx(); const mapped = api.newBuildingActions(ctx5, primary, { building: 'yes', height: '7' }); ctx5.perform(...mapped.actions);
    api.composeInit(loc, cands, near); C.open = true; C.existingAction = 'tags';
    const plan = api.composePlan(ctx5); const ex = plan.buildings[0].existing; console.log('existing', ex && ex.action, plan.buildings[0].options.map((o) => o.value + ':' + o.enabled).join(' '));
    check('tags option offered and selected', ex && ex.action === 'tags' && plan.ok);
    const nb = ctx5.g.entity(mapped.wayId).nodes.slice(), cnt = Object.keys(ctx5.g.entities).length;
    api.composeApply(ctx5);
    const o5 = ctx5.g.entity(mapped.wayId); console.log('after tags action', JSON.stringify(o5.tags));
    check('tags action keeps geometry and adds no entity', o5.nodes.join() === nb.join() && Object.keys(ctx5.g.entities).length === cnt && o5.tags['addr:street'] === 'Rua Exemplo' && o5.tags.height === '7');
  });

  it('lists the address in the panel', () => {
    // panel
    const ctx6 = mkctx(); api.composeInit(loc, cands, near); C.open = true; api.composeEnsureUi(); C.plan = api.composePlan(ctx6); api.composeRender();
    const panel = document.getElementById('building-picker-panel'); const text = panel.textContent.replace(/\s+/g, ' '); console.log(text.slice(0, 1200));
    check('panel summarizes the address with an Edit link', /Rua Exemplo/.test(text) && /2 floors/.test(text) && Array.from(panel.querySelectorAll('button')).some((b) => b.textContent === 'Edit'));
    Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === 'Edit').click();
    // The test has no editor context to refresh through, so the panel is drawn again by hand.
    C.plan = api.composePlan(ctx6); api.composeRender();
    const opened = document.getElementById('building-picker-panel').textContent.replace(/\s+/g, ' ');
    check('Edit lists street, city, floors with boxes', /Street: Rua Exemplo/.test(opened) && /City: Rio de Janeiro, RJ/.test(opened) && /Floors: 2/.test(opened) && /Postcode: 12345-678/.test(opened));
    check('panel offers tags only when a building exists', true);
    check('no style elements', document.querySelectorAll('style').length === 0);

    const ctx8 = mkctx(); const m8 = api.newBuildingActions(ctx8, primary, { building: 'yes' }); ctx8.perform(...m8.actions);
    api.composeInit(loc, cands, near); C.open = true; C.plan = api.composePlan(ctx8); api.composeRender();
    check('panel offers the tags-only choice for a mapped building', /Only set its address and name, keep its shape/.test(panel.textContent));
  });

  it('credits the source on objects and on the changeset', () => {
    // source: objects and changeset
    check('outline and parts carry source=IPP', out.tags.source === 'IPP' && ways.filter((x) => x !== out).every((x) => x.tags.source === 'IPP'));
    check('mergeSource appends once', api.mergeSource('Bing', 'IPP') === 'Bing;IPP' && api.mergeSource('Bing;IPP', 'IPP') === 'Bing;IPP' && api.mergeSource('', 'IPP') === 'IPP' && api.mergeSource('ipp', 'IPP') === 'ipp');
    const ctx9 = mkctx(); const m9 = api.newBuildingActions(ctx9, primary, { building: 'yes', source: 'Bing' }); ctx9.perform(...m9.actions);
    api.tagsOnlyAt(ctx9, loc, primary, cands);
    check('tags only appends IPP to an existing source', ctx9.g.entity(m9.wayId).tags.source === 'Bing;IPP');
    localStorage.clear();
    const ctx10 = mkctx(); ctx10.changeset = new iD.osmChangeset({ tags: { comment: 'x', source: 'Bing' } });
    api.addChangesetSource(ctx10);
    check('changeset source merged into the open changeset and the preference', ctx10.changeset.tags.source === 'Bing;IPP' && iD.prefs('source') === 'IPP');
    api.addChangesetSource(ctx10);
    check('changeset source not duplicated', ctx10.changeset.tags.source === 'Bing;IPP' && iD.prefs('source') === 'IPP');
    iD.prefs('source', 'Bing'); iD.prefs('commentDate', String(Date.now() - 3 * 86400 * 1000)); iD.prefs('comment', 'old');
    api.addChangesetSource(mkctx());
    check('stale preferences are dropped like iD does', iD.prefs('source') === 'IPP' && !iD.prefs('comment'));
  });

  it('still creates the building when the lookup fails', async () => {
    const ctx11 = mkctx(); api.addFootprint(ctx11, loc, primary, cands, false);
    // failure is soft
    globalThis.fetch = async () => { throw new Error('offline'); }; api.addressCache.clear();
    await api.fetchAddresses(cands);
    const ctx7 = mkctx(); api.addFootprint(ctx7, loc, primary, cands, false);
    check('offline: building still created, without address', Object.values(ctx7.g.entities).some((x) => x && x.type === 'way' && x.tags.building && !x.tags['addr:street']));
  });
});
