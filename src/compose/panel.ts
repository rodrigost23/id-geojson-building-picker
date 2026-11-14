import { composeDraw } from './draw.js';
import { composeClose } from './execute.js';
import { composePlan, composeTogglePromoted } from './plan.js';
import { composePlanFor, composeShortcutApply, composeSummary, shortcutState } from './shortcuts.js';
import type { ShortcutKind } from './shortcuts.js';
import { STATE_COLORS, compose } from './state.js';
import { CONFIG, VERSION } from '../config.js';
import { houseNumberOf, partUse } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { ringArea } from '../geometry/local.js';
import { ringDifference } from '../geometry/rings.js';
import { mapNodeOf } from '../gestures/events.js';
import { SVG_NS } from '../gestures/preview.js';
import { FILL_KEYS } from '../osm/address-tags.js';
import { heightValue } from '../osm/tags.js';
import type { Candidate, Ring } from '../types.js';
import type { AddressRecord, BaseEntry, BuildingPlan, ExistingPlan, Plan } from './types.js';

// Panel. Every style goes through element.style, which a page policy on inline style
// elements does not block. The panel reads top to bottom: what the shortcuts do, the result,
// the footprints with one state each, and the options.

/** The colors of the panel. Footprint states use STATE_COLORS, the same as the map overlay. */
const INK = { slab: '#171b21', row: '#20262e', rowHigh: '#2a323d', line: '#333c48', text: '#e8ecf1', muted: '#9aa5b3', warn: '#ffb340' };

export type FootprintState = 'in' | 'own' | 'out';

const TINT: Record<FootprintState, string> = { in: 'rgba(77,163,255,0.22)', own: 'rgba(47,211,160,0.22)', out: 'rgba(142,152,166,0.2)' };

export const PANEL_STYLE = {
  position: 'fixed',
  zIndex: '99996',
  boxSizing: 'border-box',
  flexDirection: 'column',
  overflow: 'hidden',
  padding: '0',
  borderRadius: '8px',
  border: `1px solid ${INK.line}`,
  background: INK.slab,
  color: INK.text,
  font: '13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  display: 'none',
  boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
};

/** Whether the field list of the address section is open. It resets whenever the panel opens. */
let addressOpen = false;

/** Every choice the panel holds, as text. Comparing it with the text from when the panel opened tells whether anything was changed. */
function composeSignature() {
  const entries = (map: Map<string, unknown>) => [...map.entries()].map(([key, value]) => `${key}=${String(value)}`).sort().join(',');
  const keys = (set: Set<string>) => [...set].sort().join(',');
  return [
    entries(compose.mode), keys(compose.include), keys(compose.split), keys(compose.cut), keys(compose.promoted),
    compose.flat, compose.tags, compose.unionBases, compose.unionHeight, entries(compose.groupOn), entries(compose.groupHeight),
    compose.existingAction, compose.removeParts, JSON.stringify(compose.fields),
  ].join('|');
}

/** The choices as they were when the panel opened. */
let baseline = '';

export function css<T extends HTMLElement | SVGElement>(node: T, declarations: Record<string, string>): T {
  Object.assign(node.style, declarations);
  return node;
}

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, declarations?: Record<string, string> | null, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (declarations) css(node, declarations);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function composeEnsureUi() {
  if (compose.panel) return;
  compose.panel = css(make('div'), PANEL_STYLE);
  compose.panel.id = 'building-picker-panel';
  document.body.appendChild(compose.panel);
  compose.svg = document.createElementNS(SVG_NS, 'svg');
  compose.svg.id = 'building-picker-overlay';
  compose.svg.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;z-index:99989;pointer-events:none;display:none;';
  document.body.appendChild(compose.svg);
}

export function composePlace() {
  const ctx = getContext();
  if (!ctx || !compose.panel) return;
  const wrapper = document.querySelector('.main-map');
  const surface = wrapper || mapNodeOf(ctx);
  if (!surface) return;
  const rect = surface.getBoundingClientRect();
  const top = Math.max(rect.top, 0) + 10;
  const width = Math.max(Math.min(340, rect.width - 20), 220);
  const clickX = compose.click ? compose.click.x : rect.left;
  // The panel goes on the side of the map away from the click, so the building stays visible.
  const right = clickX < rect.left + rect.width / 2;
  const left = right ? rect.left + rect.width - width - 10 : Math.max(rect.left, 0) + 10;
  css(compose.panel, {
    left: `${Math.max(left, 0)}px`,
    top: `${top}px`,
    width: `${width}px`,
    maxHeight: `${Math.max(window.innerHeight - top - 20, 160)}px`,
  });
}

export function composeOpen() {
  composeEnsureUi();
  compose.open = true;
  compose.checked = false;
  addressOpen = false;
  baseline = composeSignature();
  composeRefresh();
}

export function composeRefresh() {
  const ctx = getContext();
  if (!ctx || !compose.open) return;
  compose.plan = composePlan(ctx);
  composeRender();
  cancelAnimationFrame(compose.frame);
  composeDraw();
}

export function composeSelfCheck() {
  const panel = compose.panel;
  if (!panel) return;
  const computed = window.getComputedStyle(panel);
  const box = panel.getBoundingClientRect();
  const sized = box.width > 0 && box.height > 0;
  const onScreen = !sized || (box.right > 0 && box.bottom > 0 && box.left < window.innerWidth && box.top < window.innerHeight);
  if (computed.position !== 'fixed' || !onScreen) {
    toast(`Building picker ${VERSION}: the panel could not be placed on the screen.`);
  }
}

export function composeHeightLabel(item: Candidate) {
  const height = heightValue(item.props);
  return height ? `${height} m` : 'n/a';
}

export function composeChips(options: number[], value: number | null | undefined, onPick: (option: number) => void, disabled?: boolean) {
  const row = make('span', { display: 'inline-flex', gap: '4px', flexWrap: 'wrap', marginLeft: '6px' });
  options.forEach((option) => {
    const chip = make('button', {
      padding: '1px 8px',
      border: `1px solid ${option === value ? STATE_COLORS.in : INK.line}`,
      borderRadius: '999px',
      background: option === value ? TINT.in : 'transparent',
      color: INK.text,
      cursor: disabled ? 'default' : 'pointer',
      opacity: disabled ? '0.45' : '1',
      font: '12px system-ui, sans-serif',
    }, `${option} m`);
    chip.disabled = Boolean(disabled);
    chip.addEventListener('click', () => onPick(option));
    row.appendChild(chip);
  });
  return row;
}

/** Checkboxes and radio buttons: a fixed small size, so the editor's own input styling does not blow them up. */
const controlStyle = () => ({ flex: 'none', width: '14px', height: '14px', margin: '2px 0 0', accentColor: STATE_COLORS.in });

export function composeCheckbox(label: string, checked: boolean, onChange: (checked: boolean) => void, disabled?: boolean, hint?: string) {
  const row = make('label', { display: 'flex', alignItems: 'flex-start', flexWrap: 'wrap', columnGap: '8px', rowGap: '2px', padding: '3px 0', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? '0.5' : '1' });
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = Boolean(checked);
  box.disabled = Boolean(disabled);
  css(box, controlStyle());
  box.addEventListener('change', () => onChange(box.checked));
  // The label and its hint share one column, so the box stays beside the first line of text.
  const text = make('span', { flex: '1 1 120px', minWidth: '0', overflowWrap: 'anywhere' });
  text.appendChild(make('span', null, label));
  if (hint) text.appendChild(make('span', { display: 'block', color: INK.warn, fontSize: '12px' }, hint));
  row.append(box, text);
  return row;
}

/** A quiet text button, for a secondary action inside a row. */
export function composeLink(label: string, title: string, onClick: (event: Event) => void, state: { active?: boolean; disabled?: boolean } = {}) {
  const button = make('button', {
    padding: '0',
    border: '0',
    background: 'none',
    color: STATE_COLORS.in,
    textDecoration: 'underline',
    cursor: state.disabled ? 'default' : 'pointer',
    opacity: state.disabled ? '0.45' : '1',
    font: '12px system-ui, sans-serif',
    whiteSpace: 'nowrap',
  }, label);
  button.title = title;
  button.disabled = Boolean(state.disabled);
  button.addEventListener('click', onClick);
  return button;
}

const THUMB_FILL = { in: 'rgba(77,163,255,0.28)', own: 'rgba(47,211,160,0.28)', out: 'rgba(142,152,166,0.10)' };

/**
 * A small drawing of a footprint in the look of its state: solid blue in the building, solid green
 * for a building of its own, dashed grey when left out. Holes are cut out of the shape.
 */
export function composeThumb(outer: Ring, holes: Ring[], state: FootprintState, width = 44, height = 34): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.style.flex = 'none';
  const open = outer.slice(0, -1);
  if (open.length < 3) return svg;
  const lat = open.reduce((sum, p) => sum + p[1], 0) / open.length;
  const stretch = Math.cos((lat * Math.PI) / 180);
  const xs = open.map((p) => p[0] * stretch);
  const ys = open.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const y1 = Math.max(...ys);
  const spanX = Math.max(Math.max(...xs) - x0, 1e-9);
  const spanY = Math.max(y1 - Math.min(...ys), 1e-9);
  const pad = 3;
  const scale = Math.min((width - 2 * pad) / spanX, (height - 2 * pad) / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  const path = (ring: Ring) =>
    `M${ring.slice(0, -1).map((p) => `${(offsetX + (p[0] * stretch - x0) * scale).toFixed(1)},${(offsetY + (y1 - p[1]) * scale).toFixed(1)}`).join('L')}Z`;
  const shape = document.createElementNS(SVG_NS, 'path');
  shape.setAttribute('d', [outer, ...holes].map(path).join(''));
  shape.setAttribute('fill-rule', 'evenodd');
  shape.setAttribute('fill', THUMB_FILL[state]);
  shape.setAttribute('stroke', STATE_COLORS[state]);
  shape.setAttribute('stroke-width', state === 'out' ? '1.2' : '1.8');
  shape.setAttribute('stroke-linejoin', 'round');
  if (state === 'out') shape.setAttribute('stroke-dasharray', '3 2.5');
  svg.appendChild(shape);
  return svg;
}

/** One block of the panel, told apart from the previous one by a line. */
function composeSection(panel: HTMLElement, title?: string): HTMLElement {
  const section = make('div', {
    padding: '10px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    borderTop: panel.childElementCount ? `1px solid ${INK.line}` : '0',
  });
  if (title) section.appendChild(make('div', { fontWeight: '600' }, title));
  panel.appendChild(section);
  return section;
}

function composeSubheading(text: string) {
  return make('div', { margin: '4px 0 0', fontSize: '12px', fontWeight: '600', color: INK.muted }, text);
}

/** A one-line note: a dot in the color of the state, then what the choice does. */
function composeEffect(text: string, color: string) {
  const line = make('div', { display: 'flex', gap: '6px', alignItems: 'baseline', color: INK.muted, fontSize: '12px' });
  line.append(make('span', { flex: 'none', width: '7px', height: '7px', borderRadius: '50%', background: color }), make('span', { minWidth: '0' }, text));
  return line;
}

/** Radio-like buttons side by side. The chosen one takes the color of its state. */
function composeSegmented(label: string, options: [string, string, FootprintState][], current: string, onPick: (value: string) => void, disabled = false) {
  const group = make('div', {
    display: 'grid',
    gridAutoFlow: 'column',
    gridAutoColumns: '1fr',
    border: `1px solid ${INK.line}`,
    borderRadius: '6px',
    overflow: 'hidden',
    opacity: disabled ? '0.4' : '1',
  });
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  options.forEach(([value, text, state], index) => {
    const chosen = value === current;
    const button = make('button', {
      padding: '4px 4px',
      border: '0',
      borderLeft: index ? `1px solid ${INK.line}` : '0',
      background: chosen ? TINT[state] : 'transparent',
      boxShadow: chosen ? `inset 0 -2px 0 ${STATE_COLORS[state]}` : 'none',
      color: chosen ? '#fff' : INK.muted,
      fontWeight: chosen ? '600' : '400',
      font: `${chosen ? '600' : '400'} 12px system-ui, sans-serif`,
      cursor: disabled ? 'not-allowed' : 'pointer',
    }, text);
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(chosen));
    button.disabled = disabled;
    button.addEventListener('click', () => onPick(value));
    group.appendChild(button);
  });
  return group;
}

/** A card for one footprint. Hovering it highlights the footprint on the map. */
function composeCard(focusKey: string, nested: boolean) {
  const card = make('div', { background: INK.row, borderRadius: '6px', padding: '8px 10px 9px', display: 'flex', flexDirection: 'column', gap: '7px', position: 'relative' });
  if (nested) {
    css(card, { marginLeft: '16px' });
    card.appendChild(make('span', { position: 'absolute', left: '-9px', top: '-4px', height: 'calc(50% + 4px)', width: '9px', boxSizing: 'border-box', borderLeft: `2px solid ${INK.line}`, borderBottom: `2px solid ${INK.line}`, borderBottomLeftRadius: '6px' }));
  }
  card.addEventListener('mouseenter', () => {
    compose.focus = focusKey;
    card.style.background = INK.rowHigh;
  });
  card.addEventListener('mouseleave', () => {
    compose.focus = null;
    card.style.background = INK.row;
  });
  return card;
}

/** The thumbnail, the main line and the smaller line of a card. */
function composeCardTop(thumb: SVGSVGElement, title: string, detail: string, side?: HTMLElement) {
  const top = make('div', { display: 'flex', gap: '10px', alignItems: 'center' });
  const text = make('div', { flex: '1', minWidth: '0' });
  text.append(make('div', { fontWeight: '600' }, title), make('div', { color: INK.muted, fontSize: '12px' }, detail));
  top.append(thumb, text);
  if (side) top.appendChild(side);
  return top;
}

/**
 * The presets at the top. Each one applies at once with one change from the defaults, so they
 * are only offered while nothing below has been changed. Hovering one previews it on the map
 * without touching the panel state.
 */
function composeShortcuts(panel: HTMLElement, plan: Plan | null) {
  const ctx = getContext();
  if (!ctx || composeSignature() !== baseline) return;
  const section = composeSection(panel, 'Apply in one click');
  const idle = 'Applies right away. Change anything below and these go away.';
  const hint = make('div', { color: INK.muted, fontSize: '12px', minHeight: '16px' }, idle);
  const preview = (kind: ShortcutKind | null) => {
    compose.plan = kind ? composePlanFor(ctx, kind) : composePlan(ctx);
    hint.textContent = kind ? `Preview: ${composeSummary(compose.plan)}` : idle;
  };
  const defs: [ShortcutKind, string][] = [
    ['flat', 'As one building'],
    ['geometry', 'Geometry only'],
    ['address', 'Address only, keep shape'],
    ['update', 'Update existing'],
  ];
  const grid = make('div', { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' });
  defs.forEach(([kind, label]) => {
    const state = shortcutState(ctx, kind, plan);
    if (!state.shown) return;
    const button = make('button', {
      padding: '8px 10px',
      border: `1px solid ${INK.line}`,
      borderRadius: '6px',
      background: 'transparent',
      color: INK.text,
      cursor: state.enabled ? 'pointer' : 'not-allowed',
      opacity: state.enabled ? '1' : '0.4',
      font: '500 13px system-ui, sans-serif',
    }, label);
    button.disabled = !state.enabled;
    if (!state.enabled && state.reason) button.title = state.reason;
    button.addEventListener('click', () => composeShortcutApply(kind));
    ['mouseenter', 'focus'].forEach((name) => button.addEventListener(name, () => preview(kind)));
    ['mouseleave', 'blur'].forEach((name) => button.addEventListener(name, () => preview(null)));
    grid.appendChild(button);
  });
  section.append(grid, hint);
}

/** The text of the apply button: what it will do with the choices as they are now. */
function composeApplyLabel(plan: Plan) {
  if (plan.buildings.every((building) => building.existing && building.existing.action === 'tags')) return 'Add address, keep shape';
  const count = plan.buildings.length;
  return `Apply ${count} building${count === 1 ? '' : 's'}`;
}

/** What the plan will make, one card per building. */
function composeResult(panel: HTMLElement, plan: Plan | null) {
  const section = composeSection(panel, 'Result');
  section.setAttribute('aria-live', 'polite');
  if (!plan || !plan.buildings.length) {
    section.appendChild(make('p', { margin: '0', color: INK.muted }, plan && plan.notes[0] ? plan.notes[0] : 'Nothing to map. Choose at least one footprint.'));
    return;
  }
  plan.buildings.forEach((building: BuildingPlan, index) => {
    const tagsOnly = Boolean(building.existing && building.existing.action === 'tags');
    const shape = tagsOnly && building.existing ? building.existing.ring : building.outline.ring;
    const holes = tagsOnly ? [] : building.outline.holes || [];
    const area = Math.round(ringArea(shape) - holes.reduce((sum, hole) => sum + ringArea(hole), 0));
    const height = building.outline.tags.height;
    const partCount = building.parts.length + (building.ground ? 1 : 0);
    const title = tagsOnly ? 'Building already mapped here' : plan.buildings.length > 1 ? `Building ${index + 1}` : 'Building';
    const detail = tagsOnly
      ? 'Shape unchanged. Adds address, name and levels.'
      : `${area} m², ${height ? `${height} m high` : 'no height'}${building.flat || !partCount ? ', no parts' : `, ${partCount} part${partCount === 1 ? '' : 's'}`}`;
    const card = make('div', { display: 'flex', flexDirection: 'column', gap: '2px' });
    card.appendChild(composeCardTop(composeThumb(shape, holes, tagsOnly || building.main ? 'in' : 'own'), title, detail));
    const filled = Object.entries(building.outline.tags).filter(([key]) => FILL_KEYS.includes(key));
    if (filled.length) {
      card.appendChild(make('div', { marginLeft: '54px', color: INK.muted, fontSize: '12px' }, filled.map(([key, value]) => `${key.replace('addr:', '')}=${value}`).join(' · ')));
    }
    section.appendChild(card);
  });
  if (plan.ignored.length) {
    section.appendChild(composeEffect(`Left out: ${plan.ignored.length} footprint${plan.ignored.length === 1 ? '' : 's'}`, STATE_COLORS.out));
  }
}

const BASE_OPTIONS: [string, string, FootprintState][] = [['in', 'In the building', 'in'], ['apart', 'Own building', 'own'], ['ignore', 'Leave out', 'out']];

/** One base with the footprints standing on it. */
function composeBaseRows(section: HTMLElement, entry: BaseEntry, where: string) {
  const mode = compose.mode.get(entry.item.key) ?? 'ignore';
  const state: FootprintState = mode === 'in' ? 'in' : mode === 'apart' ? 'own' : 'out';
  const house = houseNumberOf(entry.item);
  const card = composeCard(entry.item.key, false);
  const side = entry.promoted
    ? composeLink('Use as part again', 'This footprint is mapped as a building of its own. Click to make it a part again.', () => {
        composeTogglePromoted(entry.item.key);
        composeRefresh();
      })
    : undefined;
  card.appendChild(
    composeCardTop(
      composeThumb(entry.item.ring, [], state),
      `${composeHeightLabel(entry.item)}, ${Math.round(entry.item.area)} m²`,
      `${entry.item.code}${house ? `, no. ${house}` : ''}${where ? `, ${where}` : ''}`,
      side,
    ),
  );
  card.appendChild(
    composeSegmented(`Footprint ${composeHeightLabel(entry.item)}`, BASE_OPTIONS, mode, (value) => {
      compose.mode.set(entry.item.key, value);
      composeRefresh();
    }),
  );
  card.appendChild(
    composeEffect(mode === 'in' ? 'Mapped as the outline of the building.' : mode === 'apart' ? 'Mapped as a separate building of its own.' : 'Not mapped.', STATE_COLORS[state]),
  );
  section.appendChild(card);

  entry.parts.forEach((part) => {
    const kind = CONFIG.partKinds[part.code] || 'part';
    const optional = partUse(part.code) === 'optional';
    const split = compose.split.has(part.key);
    const included = compose.include.has(part.key);
    const baseOff = mode === 'ignore';
    const partState: FootprintState = baseOff ? 'out' : split ? 'own' : included ? 'in' : 'out';
    const current = split ? 'own' : included ? 'in' : 'out';
    const rest = baseOff ? null : ringDifference(entry.item.ring, part.ring);
    const lost = Math.round(part.area);
    const row = composeCard(part.key, true);
    const promote = composeLink(
      'Use as building',
      'Map this footprint as the building, for when the footprint it stands on is only the lot or yard.',
      (event) => {
        event.preventDefault();
        compose.split.delete(part.key);
        composeTogglePromoted(part.key);
        composeRefresh();
      },
      { disabled: baseOff },
    );
    row.appendChild(composeCardTop(composeThumb(part.ring, [], partState, 36, 28), `${composeHeightLabel(part)}, ${lost} m²`, `${part.code}, ${kind}${optional && !included && !split ? ', off by default' : ''}`, promote));
    row.appendChild(
      composeSegmented(
        `${part.code} ${composeHeightLabel(part)}`,
        [['in', 'In the building', 'in'], ['own', rest || split ? 'Own building' : 'Own building', 'own'], ['out', 'Leave out', 'out']],
        current,
        (value) => {
          if (value === 'in') {
            compose.include.add(part.key);
            compose.split.delete(part.key);
            compose.cut.delete(part.key);
          } else if (value === 'own') {
            compose.split.add(part.key);
            compose.include.delete(part.key);
            compose.cut.delete(part.key);
          } else {
            compose.include.delete(part.key);
            compose.split.delete(part.key);
          }
          composeRefresh();
        },
        baseOff,
      ),
    );
    const cut = compose.cut.has(part.key) && partState === 'out' && !baseOff;
    if (partState === 'out' && !baseOff) {
      row.appendChild(
        composeCheckbox('Also cut it out of the outline', cut, (checked) => {
          if (checked) compose.cut.add(part.key);
          else compose.cut.delete(part.key);
          composeRefresh();
        }, !rest && !cut, !rest && !cut ? 'Only a part against the edge of its base can be cut out.' : ''),
      );
    }
    let effect: string;
    if (baseOff) effect = 'Its footprint is left out, so this one is not mapped.';
    else if (partState === 'in') effect = `Stays inside the outline as a part, ${composeHeightLabel(part)} high.`;
    else if (partState === 'own') effect = rest ? `Cut from the base and mapped as its own building. The base outline loses ${lost} m².` : 'Only a part against the edge of its base can be its own building.';
    else effect = cut ? `Not mapped. The outline loses ${lost} m².` : 'Not mapped. The outline keeps its full shape.';
    row.appendChild(composeEffect(effect, STATE_COLORS[partState]));
    section.appendChild(row);
  });
}

function composeFootprints(panel: HTMLElement) {
  const section = composeSection(panel, 'Footprints');
  const rootKey = (
    compose.bases.find((entry) => entry.item.key === compose.primaryKey) ||
    compose.bases.find((entry) => entry.parts.some((part) => part.key === compose.primaryKey)) ||
    compose.bases[0]
  )?.item.key;
  const root = compose.bases.find((entry) => entry.item.key === rootKey);
  if (root) composeBaseRows(section, root, 'where you clicked');
  const others = compose.bases.filter((entry) => entry !== root);
  if (others.length) {
    section.appendChild(composeSubheading('Nearby'));
    others.forEach((entry) => composeBaseRows(section, entry, `${Math.round(entry.item.distance)} m away`));
  }
}

/** The address of the first building that has one, as the line the options show. */
function composeAddressSummary(record: AddressRecord) {
  const f = compose.fields;
  const street = [f.street ? record.street : '', f.number ? record.number : ''].filter(Boolean).join(', ');
  return [street, f.levels && record.levels ? `${record.levels} floors` : '', f.name ? record.name : ''].filter(Boolean).join(' · ') || 'nothing selected';
}

function composeOptions(panel: HTMLElement, plan: Plan | null) {
  const section = composeSection(panel, 'Options');
  section.appendChild(
    composeCheckbox('One building, no parts', compose.flat, (checked) => {
      compose.flat = checked;
      composeRefresh();
    }),
  );
  section.appendChild(
    composeCheckbox('Address, name and levels', compose.tags, (checked) => {
      compose.tags = checked;
      composeRefresh();
    }),
  );
  if (plan && plan.unionInfo && plan.unionInfo.holes && plan.unionInfo.holes.length) {
    section.appendChild(
      make('div', { color: INK.warn, fontSize: '12px' }, `The bases enclose a hole (${plan.unionInfo.holes.map((area) => `${area} m²`).join(', ')}). The outline becomes a multipolygon.`),
    );
  }
  if (plan && plan.unionInfo && plan.unionInfo.shown) {
    const row = composeCheckbox('Merge the bases into one body', compose.unionBases, (checked) => {
      compose.unionBases = checked;
      composeRefresh();
    }, compose.flat);
    if (compose.unionBases && !compose.flat && plan.unionInfo.height) {
      row.appendChild(
        composeChips(plan.unionInfo.height.options, plan.unionInfo.height.value, (value) => {
          compose.unionHeight = value;
          composeRefresh();
        }),
      );
    }
    section.appendChild(row);
  }
  compose.groups.forEach((group) => {
    const info = plan && plan.groupInfo.get(group.id);
    if (!info) return;
    const enabled = info.enabled && !compose.flat;
    const row = composeCheckbox(
      `Merge ${info.count} roof pieces (${info.heights.join(', ')} m)`,
      info.on && enabled,
      (checked) => {
        compose.groupOn.set(group.id, checked);
        composeRefresh();
      },
      !enabled,
      !enabled && !compose.flat ? info.reason : '',
    );
    if (enabled && info.on) {
      row.appendChild(
        composeChips(info.heights, info.height, (value) => {
          compose.groupHeight.set(group.id, value);
          composeRefresh();
        }),
      );
    }
    row.addEventListener('mouseenter', () => {
      compose.focus = group.id;
    });
    row.addEventListener('mouseleave', () => {
      compose.focus = null;
    });
    section.appendChild(row);
  });
}

/** What to do about a building that is already mapped where the new one goes. */
function composeExisting(panel: HTMLElement, plan: Plan | null) {
  const main = plan && plan.buildings.find((building) => building.main && building.existing);
  if (!main) return;
  const section = composeSection(panel, 'Building already here');
  const existing = main.existing as ExistingPlan;
  main.options.forEach((option) => {
    const row = make('label', { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '3px 0', opacity: option.enabled ? '1' : '0.5' });
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'building-picker-existing';
    css(radio, controlStyle());
    radio.checked = existing.action === option.value;
    radio.disabled = !option.enabled;
    radio.addEventListener('change', () => {
      compose.existingAction = option.value;
      composeRefresh();
    });
    const text = make('span', { flex: '1', minWidth: '0' });
    text.appendChild(make('span', null, option.label));
    if (!option.enabled && option.reason) text.appendChild(make('span', { display: 'block', color: INK.warn, fontSize: '12px' }, option.reason));
    row.append(radio, text);
    section.appendChild(row);
  });
  if (existing.action === 'update' && existing.olds.length) {
    section.appendChild(
      css(
        composeCheckbox(`Remove its ${existing.olds.length} old part${existing.olds.length === 1 ? '' : 's'}`, existing.removeParts, (checked) => {
          compose.removeParts = checked;
          composeRefresh();
        }, compose.flat, compose.flat ? 'always, without parts' : ''),
        { marginLeft: '22px' },
      ),
    );
  }
}

/** The address line with an Edit link that opens the list of fields. */
function composeAddress(panel: HTMLElement, plan: Plan | null) {
  const section = composeSection(panel);
  const withAddress = plan && plan.buildings.find((building) => building.address);
  const line = make('div', { display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'baseline' });
  const label = make('span', { minWidth: '0' }, 'Address and name ');
  if (!compose.tags) {
    label.appendChild(make('small', { color: INK.muted }, 'off: only the shape, building and source tags are written'));
    line.appendChild(label);
  } else if (!withAddress) {
    label.appendChild(make('small', { color: INK.muted }, 'the cadastre has none for these footprints'));
    line.appendChild(label);
  } else {
    const record = withAddress.address as AddressRecord;
    label.appendChild(make('small', { color: INK.muted }, composeAddressSummary(record)));
    line.append(
      label,
      composeLink(addressOpen ? 'Done' : 'Edit', 'Choose which address fields are written.', () => {
        addressOpen = !addressOpen;
        composeRefresh();
      }),
    );
    section.appendChild(line);
    if (addressOpen) {
      const labels: [string, string, string | number | null | undefined][] = [
        ['street', 'Street', record.street],
        ['number', 'Number', record.number],
        ['suburb', 'Suburb', record.suburb],
        ['city', 'City', `${CONFIG.city}${CONFIG.state ? `, ${CONFIG.state}` : ''}`],
        ['postcode', 'Postcode', record.postcode],
        ['levels', 'Floors', record.levels],
        ['name', 'Name', record.name],
      ];
      const grid = make('div', { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', columnGap: '10px' });
      labels.forEach(([key, name, value]) => {
        if (!value) return;
        grid.appendChild(
          composeCheckbox(`${name}: ${value}`, Boolean(compose.fields[key]), (checked) => {
            compose.fields[key] = checked;
            composeRefresh();
          }),
        );
      });
      section.appendChild(grid);
    }
    const taken = withAddress.existing && withAddress.existing.way ? (withAddress.existing.relation || withAddress.existing.way).tags : null;
    if (taken) {
      const clash = Object.entries(withAddress.outline.tags).filter(([key, value]) => FILL_KEYS.includes(key) && taken[key] && taken[key] !== value).map(([key]) => key);
      if (clash.length) section.appendChild(make('div', { color: INK.warn, fontSize: '12px' }, `The building here already has a different ${clash.join(', ')}. It is kept.`));
    }
    return;
  }
  section.appendChild(line);
}

export function composeRender() {
  const panel = compose.panel;
  if (!panel) return;
  if (!compose.open) {
    panel.style.display = 'none';
    return;
  }
  composePlace();
  panel.style.display = 'flex';
  // The scroll position survives a redraw, so changing an option far down does not jump to the top.
  const previous = panel.querySelector('[data-body]');
  const scrolled = previous ? previous.scrollTop : 0;
  panel.textContent = '';
  const plan = compose.plan;
  const titleRow = make('div', { flex: 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', padding: '12px 14px 8px' });
  titleRow.append(make('strong', { fontSize: '14px' }, `Building picker ${VERSION}`), make('span', { color: INK.muted, fontSize: '12px' }, 'Enter applies, Esc cancels'));
  panel.appendChild(titleRow);

  // Only the body scrolls. The apply button below it is always on screen.
  const body = make('div', { flex: '1 1 auto', minHeight: '0', overflowY: 'auto' });
  body.setAttribute('data-body', '');
  panel.appendChild(body);
  composeShortcuts(body, plan);
  composeResult(body, plan);
  composeFootprints(body);
  composeOptions(body, plan);
  composeExisting(body, plan);
  composeAddress(body, plan);
  if (plan && plan.notes.length) {
    const notes = composeSection(body);
    plan.notes.forEach((note) => notes.appendChild(make('div', { color: INK.warn }, note)));
  }

  const foot = make('div', { flex: 'none', display: 'flex', gap: '8px', padding: '10px 14px 12px', borderTop: `1px solid ${INK.line}`, background: INK.slab });
  const cancel = make('button', { padding: '8px 12px', border: `1px solid ${INK.line}`, borderRadius: '6px', background: 'transparent', color: INK.text, font: '600 13px system-ui, sans-serif', cursor: 'pointer' }, 'Cancel');
  cancel.addEventListener('click', composeClose);
  const ready = Boolean(plan && plan.ok && plan.buildings.length);
  const apply = make('button', {
    flex: '1',
    padding: '8px 12px',
    border: `1px solid ${STATE_COLORS.in}`,
    borderRadius: '6px',
    background: STATE_COLORS.in,
    color: '#04121f',
    font: '600 13px system-ui, sans-serif',
    cursor: ready ? 'pointer' : 'not-allowed',
    opacity: ready ? '1' : '0.4',
  }, plan && plan.buildings.length ? composeApplyLabel(plan) : 'Nothing to apply');
  apply.disabled = !ready;
  apply.addEventListener('click', () => composeShortcutApply('add'));
  foot.append(cancel, apply);
  panel.appendChild(foot);
  body.scrollTop = scrolled;
  if (!compose.checked) {
    compose.checked = true;
    composeSelfCheck();
  }
}
