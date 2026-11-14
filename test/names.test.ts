// @ts-nocheck
import { describe, it } from 'vitest';
import { api } from './api';
import { check } from './helpers';

// OSM wants names spelled out. The cadastre abbreviates "Edifício" as "Ed.", so the script spells it out.

describe('building names', () => {
  const E = api.expandName;

  it('spells out Ed. at the start of a name', () => {
    check('with a space after it', E('Ed. Super Prix') === 'Edifício Super Prix');
    check('with no space after it', E('Ed.Santos') === 'Edifício Santos');
    check('when it is the whole name', E('Ed.') === 'Edifício');
    check('after other words', E('Condomínio Ed. Lua') === 'Condomínio Edifício Lua');
    check('inside parentheses and after a dash', E('Torre (Ed. Sol)') === 'Torre (Edifício Sol)' && E('Sol - Ed. Mar') === 'Sol - Edifício Mar');
  });

  it('keeps the case of the name', () => {
    check('capitals stay capitals', E('ED. SUPER PRIX') === 'EDIFÍCIO SUPER PRIX');
    check('lowercase stays lowercase', E('ed. lua') === 'edifício lua');
    check('a name in the usual case gets the usual case', E('Ed. Lua') === 'Edifício Lua');
  });

  it('only changes the whole abbreviation', () => {
    check('a word that ends the same way is left alone', E('Med. Center') === 'Med. Center' && E('Fed. Plaza') === 'Fed. Plaza');
    check('Ed without a period is left alone, since it may be a name', E('Ed Santos') === 'Ed Santos');
    check('a name that is already spelled out is left alone', E('Edifício Teste') === 'Edifício Teste');
    check('every abbreviation in the name is spelled out', E('Ed. Sol e Ed. Mar') === 'Edifício Sol e Edifício Mar');
  });

  it('does nothing with an empty name', () => {
    check('null stays null', E(null) === null);
    check('an empty string stays empty', E('') === '');
  });

  it('applies to the name that comes from the cadastre', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const rows = /Numero_de_porta/.test(String(url))
        ? [{ clnp: '00000100010', np: '10', nome_grupo: 'Ed. Super Prix', num_pavimentos: 2, cep: '12345678', cod_trecho: 999002 }]
        : [{ cod_trecho: 999002, completo: 'Rua Exemplo', bairro: 'Bairro Exemplo' }];
      return { ok: true, json: async () => ({ features: rows.map((a) => ({ attributes: a })) }) };
    };
    api.addressCache.clear();
    api.streetCache.clear();
    const item = { key: 'x', props: { CLNP: '00000100010' }, ring: [], bounds: [0, 0, 0, 0], area: 0, code: 'A101', distance: 0 };
    await api.fetchAddresses([item]);
    globalThis.fetch = real;
    const record = api.addressOf(item);
    check('the record has the name spelled out', record && record.name === 'Edifício Super Prix');
    check('and so does the tag', api.addressTags(record).name === 'Edifício Super Prix');
    check('with the name switched off it is not written', !('name' in api.addressTags(record, { ...api.CONFIG.addressFields, name: false })));
  });
});
