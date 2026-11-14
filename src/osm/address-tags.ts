import { CONFIG } from '../config.js';
import { mergeSource } from './tags.js';
import type { EditorContext, OsmGraph, Tags } from '../types.js';
import type { AddressFields, AddressRecord } from '../compose/types.js';

export const FILL_KEYS = ['addr:street', 'addr:housenumber', 'addr:suburb', 'addr:city', 'addr:state', 'addr:postcode', 'building:levels', 'name'];

export function addressTags(record: AddressRecord | null, fields: AddressFields = CONFIG.addressFields): Tags {
  const tags: Tags = {};
  if (!record) return tags;
  if (fields.street && record.street) tags['addr:street'] = record.street;
  if (fields.number && record.number) tags['addr:housenumber'] = record.number;
  if (fields.suburb && record.suburb) tags['addr:suburb'] = record.suburb;
  if (fields.city) {
    tags['addr:city'] = record.city || CONFIG.city;
    if (record.state || CONFIG.state) tags['addr:state'] = record.state || CONFIG.state;
  }
  if (fields.postcode && record.postcode) tags['addr:postcode'] = record.postcode;
  if (fields.levels && record.levels) tags['building:levels'] = String(record.levels);
  if (fields.name && record.name) tags.name = record.name;
  return tags;
}

/** Adds the wanted tags the building does not have yet. A different value already there is kept. */
export function fillMissing(tags: Tags, wanted: Tags) {
  const out = { ...tags };
  const set = [];
  const kept: any[] = [];
  FILL_KEYS.forEach((key) => {
    if (!wanted[key]) return;
    if (!out[key]) {
      out[key] = wanted[key];
      set.push(key);
    } else if (out[key] !== wanted[key]) {
      kept.push(key);
    }
  });
  if (wanted.source) {
    const merged = mergeSource(out.source, wanted.source);
    if (merged !== (out.source || '')) {
      out.source = merged;
      set.push('source');
    }
  }
  return { tags: out, set, kept };
}

/** Sets the address tags of a building that is already mapped, leaving its shape alone. */
export function applyTagsOnly(ctx: EditorContext, wayId: string, wanted: Tags) {
  const result: { set: string[]; kept: string[] } = { set: [], kept: [] };
  if (!Object.keys(wanted).length) return result;
  ctx.perform((g: OsmGraph) => {
    const way = g.entity(wayId);
    const filled = fillMissing(way.tags, wanted);
    result.set = filled.set;
    result.kept = filled.kept;
    return filled.set.length ? g.replace(way.update({ tags: filled.tags })) : g;
  }, 'Set address from Rio cadastre');
  return result;
}

export function tagsOnlyText(result: { set: string[]; kept: string[] }) {
  if (!result.set.length) return result.kept.length ? `Nothing to add, it already has ${result.kept.join(', ')}.` : 'Nothing to add.';
  return `Set ${result.set.join(', ')}${result.kept.length ? `. Kept the existing ${result.kept.join(', ')}` : ''}.`;
}
