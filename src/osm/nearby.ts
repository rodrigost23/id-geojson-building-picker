import { CONFIG } from '../config.js';
import { METERS_PER_DEGREE, distanceMeters, ringBounds, segmentDistance, toLocal } from '../geometry/local.js';
import { addressTags } from './address-tags.js';
import type { AddressFields, AddressRecord } from '../compose/types.js';
import type { EditorContext, OsmEntity, Point, Ring, Tags } from '../types.js';

// The address values that are already on the map around a building. This is what the address field of iD offers
// when you edit a building: the named streets near it, and the suburb, city, state and postcode that the objects near
// it carry. The cadastre spells these its own way, and an address only finds its street when the spelling is the same,
// so the value is taken from the map when the cadastre and the map mean the same thing.

export type AddressField = 'street' | 'suburb' | 'city' | 'state' | 'postcode';

export const ADDRESS_FIELDS: AddressField[] = ['street', 'suburb', 'city', 'state', 'postcode'];

/** A value found on the map, and how far from the building it is. */
export interface NearValue {
  value: string;
  distance: number;
}

export type NearbyAddress = Record<AddressField, NearValue[]>;

/** How far around the building iD looks for them. */
export const NEAR_METERS = 200;

/** What the cadastre says about one field, what will be written, and whether the map agrees. */
export interface FieldCheck {
  field: AddressField;
  /** The value of the cadastre, or null when it has none. */
  cadastre: string | null;
  /** The value that will be written. */
  chosen: string | null;
  /** The values found near the building on the map, the nearest first. */
  options: string[];
  /** The map has the same value, a different one, or nothing near the building to compare with. */
  status: 'match' | 'differs' | 'unknown';
  /** Where the value comes from: the cadastre as it is, the map's own spelling, or the user. */
  source: 'cadastre' | 'osm' | 'user';
}

/** Words the cadastre and the map may write short or long. Only for comparing, never for writing. */
const WORDS: Record<string, string> = {
  r: 'rua', av: 'avenida', al: 'alameda', tv: 'travessa', trav: 'travessa', pc: 'praca', pca: 'praca', estr: 'estrada', lgo: 'largo',
  dr: 'doutor', dra: 'doutora', prof: 'professor', profa: 'professora', eng: 'engenheiro', cel: 'coronel', gen: 'general',
  alm: 'almirante', sta: 'santa', sto: 'santo', jd: 'jardim', ed: 'edificio', pres: 'presidente', gov: 'governador', maj: 'major', mal: 'marechal',
};

const CONNECTORS = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);

/** A name as it is compared: no accents or capitals, abbreviations spelled out, and the small connecting words dropped. */
export function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !CONNECTORS.has(word))
    .map((word) => WORDS[word] || word)
    .join(' ');
}

const keyOf = (field: AddressField, value: string) => (field === 'postcode' ? value.replace(/\D/g, '') : normalizeName(value));

/** Whether two values of a field mean the same thing. */
export function sameValue(field: AddressField, a: string, b: string) {
  const left = keyOf(field, a);
  return left !== '' && left === keyOf(field, b);
}

/**
 * The address values near a building, the way iD finds them: the named streets (ways with highway and name), and the
 * addr:suburb, addr:state and addr:postcode of the objects around, and for the city also the cities and towns and the
 * administrative boundaries of the city level. Within a radius of 200 m, nearest first, without repeats.
 */
export function nearbyAddress(ctx: EditorContext, ring: Ring, radius = NEAR_METERS): NearbyAddress {
  const result: NearbyAddress = { street: [], suburb: [], city: [], state: [], postcode: [] };
  const iD = (ctx && ctx.lib) || window.iD;
  const bounds = ringBounds(ring);
  const centre: Point = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const padLat = radius / 110540;
  const padLon = radius / (METERS_PER_DEGREE * Math.cos((centre[1] * Math.PI) / 180));
  const extent = new iD.geoExtent([bounds[0] - padLon, bounds[1] - padLat], [bounds[2] + padLon, bounds[3] + padLat]);
  const graph = ctx.graph();

  const distanceTo = (entity: OsmEntity): number => {
    try {
      if (entity.type === 'node') return distanceMeters(centre, entity.loc);
      if (entity.type === 'way') {
        const points = graph.childNodes(entity).map((node: OsmEntity) => toLocal(centre, node.loc));
        let best = Infinity;
        for (let i = 0; i < points.length - 1; i++) best = Math.min(best, segmentDistance([0, 0], points[i], points[i + 1]));
        return points.length === 1 ? Math.hypot(points[0][0], points[0][1]) : best;
      }
      return distanceMeters(centre, entity.extent(graph).center());
    } catch (err) {
      return Infinity;
    }
  };

  const valuesOf = (entity: OsmEntity): [AddressField, string][] => {
    const tags: Tags = entity.tags || {};
    const found: [AddressField, string][] = [];
    if (entity.type === 'way' && tags.highway && tags.name) found.push(['street', tags.name]);
    if (tags['addr:suburb']) found.push(['suburb', tags['addr:suburb']]);
    if (tags['addr:state']) found.push(['state', tags['addr:state']]);
    if (tags['addr:postcode']) found.push(['postcode', tags['addr:postcode']]);
    if (tags.postal_code) found.push(['postcode', tags.postal_code]);
    if (tags['addr:city']) found.push(['city', tags['addr:city']]);
    else if (tags.name && ((tags.boundary === 'administrative' && tags.admin_level === '8') || tags.border_type === 'city' || ['city', 'town', 'village', 'hamlet'].includes(tags.place))) {
      found.push(['city', tags.name]);
    }
    return found;
  };

  ctx.history().intersects(extent).forEach((entity: OsmEntity) => {
    const values = valuesOf(entity);
    if (!values.length) return;
    const distance = distanceTo(entity);
    if (distance > radius) return;
    values.forEach(([field, value]) => result[field].push({ value: String(value).trim(), distance }));
  });
  ADDRESS_FIELDS.forEach((field) => {
    const seen = new Set<string>();
    result[field] = result[field]
      .sort((a, b) => a.distance - b.distance)
      .filter((near) => near.value && !seen.has(near.value) && seen.add(near.value));
  });
  return result;
}

/**
 * Compares the cadastre address with what is on the map. When the map has the same value written another way, that
 * way is written, because that is how the street is found. When the map has other values and none of them is the
 * cadastre's, the cadastre value is kept and the field is marked, for the user to choose. A value the user chose is
 * used as it is.
 */
export function checkAddress(near: NearbyAddress, record: AddressRecord, choices: Partial<Record<AddressField, string>> = {}) {
  const cadastre: Record<AddressField, string | null> = {
    street: record.street || null,
    suburb: record.suburb || null,
    city: record.city || CONFIG.city || null,
    state: record.state || CONFIG.state || null,
    postcode: record.postcode || null,
  };
  const checks: FieldCheck[] = ADDRESS_FIELDS.map((field) => {
    const options = near[field].map((item) => item.value);
    const given = cadastre[field];
    const picked = choices[field];
    if (picked) {
      return { field, cadastre: given, chosen: picked, options, source: 'user', status: options.some((value) => sameValue(field, value, picked)) ? 'match' : options.length ? 'differs' : 'unknown' } as FieldCheck;
    }
    const hit = given ? near[field].find((item) => sameValue(field, item.value, given)) : undefined;
    if (hit) return { field, cadastre: given, chosen: hit.value, options, source: hit.value === given ? 'cadastre' : 'osm', status: 'match' } as FieldCheck;
    return { field, cadastre: given, chosen: given, options, source: 'cadastre', status: given && options.length ? 'differs' : 'unknown' } as FieldCheck;
  });
  const chosen = (field: AddressField) => checks.find((check) => check.field === field)?.chosen || undefined;
  const resolved: AddressRecord = { ...record };
  if (chosen('street')) resolved.street = chosen('street');
  if (chosen('suburb')) resolved.suburb = chosen('suburb');
  if (chosen('postcode')) resolved.postcode = chosen('postcode');
  if (chosen('city')) resolved.city = chosen('city');
  if (chosen('state')) resolved.state = chosen('state');
  return { record: resolved, checks };
}

/** The address of a building as the map writes it, and what could not be settled. Nothing without an address. */
export function resolveAddress(ctx: EditorContext, record: AddressRecord | null, ring: Ring, choices: Partial<Record<AddressField, string>> = {}) {
  if (!record) return { record: null as AddressRecord | null, checks: [] as FieldCheck[] };
  try {
    return checkAddress(nearbyAddress(ctx, ring), record, choices);
  } catch (err) {
    // An editor that does not give the search of the map must not stop a building from being added.
    console.warn('[building-picker] could not look at the address values near the building', err);
    return { record, checks: [] as FieldCheck[] };
  }
}

/** The address tags of a building, with every value that the map writes another way written the map's way. */
export function addressTagsNear(ctx: EditorContext, record: AddressRecord | null, ring: Ring, fields: AddressFields = CONFIG.addressFields) {
  return addressTags(resolveAddress(ctx, record, ring).record, fields);
}
