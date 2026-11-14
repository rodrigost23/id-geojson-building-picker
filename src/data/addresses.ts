import { CONFIG } from '../config.js';
import { addressCache, cacheReady, persist, streetCache } from './cache.js';
import type { Candidate } from '../types.js';
import type { AddressRecord } from '../compose/types.js';

// Address data. The footprint service holds a cadastre code (CLNP: six digits for the
// street, five for the door). Two cadastre layers turn it into street, number, suburb,
// postcode, number of floors and building name. Every request fails soft.

export { addressCache, streetCache };

export function clnpOf(item: Candidate) {
  const code = String((item.props && item.props.CLNP) || '').trim();
  return /^\d{11}$/.test(code) ? code : null;
}

export function sqlList(values: (string | number)[]) {
  return values.map((value) => (typeof value === 'number' ? String(value) : `'${String(value).replace(/'/g, "''")}'`)).join(',');
}

export async function queryRows(url: string, where: string, fields: string): Promise<Record<string, any>[]> {
  const params = new URLSearchParams({ where, outFields: fields, returnGeometry: 'false', f: 'json' });
  const response = await fetch(`${url}?${params.toString()}`);
  if (!response.ok) throw new Error(`Service answered ${response.status}`);
  const data = await response.json();
  return (Array.isArray(data.features) ? data.features : []).map((feature: any) => feature.attributes || {});
}

export function cleanText(value: unknown): string | null {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text || null;
}

/**
 * Spells out the abbreviations of a building name, such as "Ed." for "Edifício". The case of the abbreviation is
 * kept: a name in capitals stays in capitals. An abbreviation is only taken when it starts a word, so a word that
 * merely ends the same way is left as it is.
 */
export function expandName(value: string | null): string | null {
  if (!value) return value;
  let text = value;
  CONFIG.nameExpansions.forEach(([short, full]) => {
    const escaped = short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(^|[\\s(/-])(${escaped})`, 'gi');
    text = text.replace(pattern, (_match, before: string, token: string) => {
      const spelled = token === token.toUpperCase() ? full.toUpperCase() : token === token.toLowerCase() ? full.toLowerCase() : full;
      return `${before}${spelled} `;
    });
  });
  return cleanText(text);
}

export function formatPostcode(value: unknown): string | null {
  const digits = String(value == null ? '' : value).replace(/\D/g, '');
  return digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : null;
}

/** The door row that describes the building itself: no complement, with a floor count. */
export function pickDoor(rows: Record<string, any>[]) {
  const score = (row: Record<string, any>) => (cleanText(row.compl_np) ? 0 : 2) + (Number(row.num_pavimentos) > 0 ? 1 : 0);
  return rows.slice().sort((a, b) => score(b) - score(a))[0];
}

/** @param items footprints of the service */
export async function fetchAddresses(items: Candidate[]) {
  await cacheReady();
  const wanted = [...new Set(items.map(clnpOf).filter((code): code is string => code !== null))].filter((code) => !addressCache.has(code)).slice(0, 80);
  if (!wanted.length) return;
  try {
    const doors = await queryRows(
      CONFIG.doorsUrl,
      `clnp IN (${sqlList(wanted)})`,
      'clnp,np,nome_grupo,num_pavimentos,cep,cod_trecho,compl_np',
    );
    const streets = [...new Set(doors.map((row) => row.cod_trecho).filter((id) => Number.isFinite(Number(id)) && !streetCache.has(Number(id))).map(Number))];
    if (streets.length) {
      const rows = await queryRows(CONFIG.streetsUrl, `cod_trecho IN (${sqlList(streets)})`, 'cod_trecho,completo,bairro');
      streets.forEach((id) => streetCache.set(id, null));
      rows.forEach((row) => streetCache.set(Number(row.cod_trecho), { street: cleanText(row.completo), suburb: cleanText(row.bairro) }));
    }
    wanted.forEach((code) => {
      const rows = doors.filter((row) => String(row.clnp).trim() === code);
      if (!rows.length) {
        addressCache.set(code, null);
        return;
      }
      const row = pickDoor(rows);
      const street = streetCache.get(Number(row.cod_trecho)) || {};
      const number = cleanText(row.np);
      const name = expandName(cleanText(row.nome_grupo));
      addressCache.set(code, {
        street: street.street || null,
        suburb: street.suburb || null,
        number: number && Number(number) > 0 ? number : null,
        postcode: formatPostcode(row.cep),
        levels: Number(row.num_pavimentos) > 0 ? Number(row.num_pavimentos) : null,
        name: name && !CONFIG.junkNames.test(name) ? name : null,
      });
    });
    persist('addresses', wanted.map((code) => [code, addressCache.get(code) ?? null]));
    persist('streets', streets.map((id) => [id, streetCache.get(id) ?? null]));
  } catch (err) {
    console.warn('[building-picker] address lookup failed', err);
  }
}

export function addressOf(item: Candidate): AddressRecord | null {
  const code = clnpOf(item);
  return (code && addressCache.get(code)) || null;
}

/** The record of the first footprint in the list that has one. */
export function addressFor(items: Candidate[]): AddressRecord | null {
  for (const item of items) {
    const record = addressOf(item);
    if (record) return record;
  }
  return null;
}
