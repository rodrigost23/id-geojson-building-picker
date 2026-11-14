import { composeApply } from './execute.js';
import { composeRefresh } from './panel.js';
import { composePlan } from './plan.js';
import { compose } from './state.js';
import { FILL_KEYS } from '../osm/address-tags.js';
import type { EditorContext } from '../types.js';
import type { Plan } from './types.js';

/** One-click ways to apply the panel: the current choices, or the current choices with one change. */
export type ShortcutKind = 'add' | 'flat' | 'geometry' | 'address' | 'update';

/** The panel choices a shortcut changes for the moment it applies. */
export interface Overrides {
  flat?: boolean;
  tags?: boolean;
  existingAction?: string | null;
}

export interface ShortcutState {
  shown: boolean;
  enabled: boolean;
  reason: string;
}

export function shortcutOverrides(kind: ShortcutKind): Overrides {
  if (kind === 'flat') return { flat: true };
  if (kind === 'geometry') return { tags: false };
  if (kind === 'address') return { tags: true, existingAction: 'tags' };
  if (kind === 'update') return { existingAction: 'update' };
  return {};
}

function withOverrides<T>(overrides: Overrides, run: () => T): T {
  const saved = { flat: compose.flat, tags: compose.tags, existingAction: compose.existingAction };
  Object.assign(compose, overrides);
  try {
    return run();
  } finally {
    Object.assign(compose, saved);
  }
}

/** The plan the panel would have if the shortcut were applied. Nothing in the panel state changes. */
export function composePlanFor(ctx: EditorContext, kind: ShortcutKind): Plan {
  return withOverrides(shortcutOverrides(kind), () => composePlan(ctx));
}

const hasAddress = (plan: Plan) => plan.buildings.some((building) => Object.keys(building.outline.tags).some((key) => FILL_KEYS.includes(key)));

/** Whether a shortcut can be used for what the panel holds now, and why not when it cannot. */
export function shortcutState(ctx: EditorContext, kind: ShortcutKind, current: Plan | null): ShortcutState {
  const ready = Boolean(current && current.ok && current.buildings.length);
  if (kind === 'add') return { shown: true, enabled: ready, reason: current && current.notes[0] ? current.notes[0] : 'Nothing to apply.' };
  if (kind === 'flat') {
    const hasParts = Boolean(current && current.buildings.some((building) => building.parts.length || building.ground));
    return { shown: true, enabled: ready && !compose.flat && hasParts, reason: compose.flat ? 'Already without parts.' : 'There are no parts to drop.' };
  }
  if (kind === 'geometry') {
    const plan = withOverrides({ tags: true }, () => composePlan(ctx));
    return { shown: true, enabled: ready && compose.tags && hasAddress(plan), reason: compose.tags ? 'The cadastre has no address for these footprints.' : 'Already without address.' };
  }
  const plan = withOverrides({ tags: true }, () => composePlan(ctx));
  const main = plan.buildings.find((building) => building.main);
  const existing = main && main.existing;
  const option = main && main.options.find((candidate) => candidate.value === (kind === 'address' ? 'tags' : 'update'));
  if (kind === 'update') {
    const shown = Boolean(existing && existing.kind !== 'create' && option && option.enabled);
    return { shown, enabled: shown && ready, reason: '' };
  }
  if (!existing) return { shown: true, enabled: false, reason: 'No building is mapped here yet.' };
  return { shown: true, enabled: Boolean(option && option.enabled) && ready, reason: option && !option.enabled ? option.reason : '' };
}

/** A short line telling what a plan will do, for the preview under the shortcuts. */
export function composeSummary(plan: Plan): string {
  if (!plan.buildings.length) return plan.notes[0] || 'Nothing to apply.';
  if (plan.buildings.every((building) => building.existing && building.existing.action === 'tags')) {
    return 'Adds the address, name and levels to the building already mapped. Its shape stays.';
  }
  const count = plan.buildings.length;
  const flat = plan.buildings.every((building) => building.flat);
  return `${count} building${count === 1 ? '' : 's'}${flat ? ', no parts' : ''}${hasAddress(plan) ? '' : ', geometry only'}.`;
}

/** Applies the panel with the shortcut's change. The change is dropped if the plan is refused and the panel stays open. */
export function composeShortcutApply(kind: ShortcutKind) {
  const overrides = shortcutOverrides(kind);
  const saved = { flat: compose.flat, tags: compose.tags, existingAction: compose.existingAction };
  Object.assign(compose, overrides);
  composeApply();
  if (compose.open) {
    Object.assign(compose, saved);
    composeRefresh();
  }
}
