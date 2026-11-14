import { CONFIG } from '../config.js';
import type { Props, Tags } from '../types.js';

// Source data.

export function typeCode(props: Props) {
  return String(props[CONFIG.typeProperty] || '').split(' ')[0];
}

export function priorityOf(code: string) {
  const index = CONFIG.typePriority.indexOf(code);
  return index === -1 ? CONFIG.typePriority.length : index;
}

export function heightValue(props: Props) {
  const raw = Number(props[CONFIG.heightProperty]);
  if (!CONFIG.addHeight || !Number.isFinite(raw) || raw <= CONFIG.minHeight) return null;
  return String(Math.round(raw * 10) / 10);
}

export function buildTags(props: Props, asPart: boolean): Tags {
  const base = asPart
    ? { 'building:part': 'yes' }
    : CONFIG.typeTags[typeCode(props)] || CONFIG.baseTags;
  const tags = { ...base };
  const height = heightValue(props);
  if (height) tags.height = height;
  if (CONFIG.sourceTag) tags.source = CONFIG.sourceTag;
  return tags;
}

export function withSource(tags: Tags) {
  return CONFIG.sourceTag ? { ...tags, source: CONFIG.sourceTag } : tags;
}

/** Adds one value to a semicolon list, unless it is already there. */
export function mergeSource(current: string | undefined, value: string) {
  const parts = String(current || '').split(';').map((part) => part.trim()).filter(Boolean);
  if (!value || parts.some((part) => part.toLowerCase() === value.toLowerCase())) return parts.join(';');
  return [...parts, value].join(';');
}

/** Tags for a footprint that becomes the building outline, never a part. */
export function outlineTags(props: Props, fill?: Tags | null): Tags {
  const typed = CONFIG.typeTags[typeCode(props)];
  const tags = { ...(typed && typed.building ? typed : CONFIG.baseTags) };
  const height = heightValue(props);
  if (height) tags.height = height;
  if (CONFIG.sourceTag) tags.source = CONFIG.sourceTag;
  return { ...tags, ...(fill || {}) };
}
