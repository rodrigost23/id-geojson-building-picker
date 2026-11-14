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
import type { Candidate, Ring, Tags } from '../types.js';
import type { AddressRecord, BaseEntry, ExistingPlan, Plan } from './types.js';

// Panel. Every style goes through element.style, which a page policy on inline style
// elements does not block. The panel has three parts: the title, a body that scrolls (presets,
// footprints, options, address) and a footer that never scrolls (what will happen, and Apply).

/** The colors of the panel. Footprint states use STATE_COLORS, the same as the map overlay. */
const INK = { slab: '#171b21', row: '#20262e', rowHigh: '#2a323d', line: '#333c48', text: '#e8ecf1', muted: '#9aa5b3', warn: '#ffb340' };

export type FootprintState = 'in' | 'own' | 'out';

const TINT: Record<FootprintState, string> = { in: 'rgba(77,163,255,0.22)', own: 'rgba(47,211,160,0.22)', out: 'rgba(142,152,166,0.2)' };

const STATE_NAMES: Record<FootprintState, string> = { in: 'In the building', own: 'Own building', out: 'Leave out' };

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

/** The address of a building as a person reads it: street and number, suburb, floors, name. */
export function composeAddressLine(tags: Tags): string {
  const street = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(', ');
  const levels = tags['building:levels'];
  const floors = levels ? `${levels} ${Number(levels) === 1 ? 'floor' : 'floors'}` : '';
  return [street, tags['addr:suburb'], floors, tags.name].filter(Boolean).join(' · ');
}

/**
 * A pill that is filled when on. It replaces the checkbox, so a row of options takes one line
 * instead of one row each. With `value` set it is a plain choice among several, without the dot.
 */
export function composeChip(label: string, pressed: boolean, onClick: () => void, options: { disabled?: boolean; title?: string; value?: boolean } = {}) {
  const chip = make('button', {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: options.value ? '3px 9px' : '3px 10px',
    border: `1px solid ${pressed ? STATE_COLORS.in : INK.line}`,
    borderRadius: '999px',
    background: pressed ? TINT.in : 'transparent',
    color: pressed ? INK.text : INK.muted,
    font: '12px system-ui, sans-serif',
    cursor: options.disabled ? 'not-allowed' : 'pointer',
    opacity: options.disabled ? '0.4' : '1',
    textAlign: 'left',
  });
  if (!options.value) {
    chip.appendChild(make('span', { flex: 'none', width: '8px', height: '8px', borderRadius: '50%', boxSizing: 'border-box', border: `1.5px solid ${pressed ? STATE_COLORS.in : INK.muted}`, background: pressed ? STATE_COLORS.in : 'transparent' }));
  }
  chip.appendChild(make('span', null, label));
  chip.setAttribute('aria-pressed', String(pressed));
  chip.disabled = Boolean(options.disabled);
  if (options.title) chip.title = options.title;
  chip.addEventListener('click', onClick);
  return chip;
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

/** A small square button with one symbol, for a secondary action in a row that has no room for a word. */
function composeIconButton(symbol: string, title: string, onClick: (event: Event) => void) {
  const button = make('button', {
    flex: 'none',
    width: '22px',
    height: '22px',
    padding: '0',
    border: `1px solid ${INK.line}`,
    borderRadius: '5px',
    background: 'transparent',
    color: STATE_COLORS.in,
    font: '13px system-ui, sans-serif',
    cursor: 'pointer',
  }, symbol);
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', onClick);
  return button;
}

const THUMB_FILL = { in: 'rgba(77,163,255,0.28)', own: 'rgba(47,211,160,0.28)', out: 'rgba(142,152,166,0.10)' };

/**
 * A small drawing of a footprint in the look of its state: solid blue in the building, solid green
 * for a building of its own, dashed grey when left out. Holes are cut out of the shape.
 */
export function composeThumb(outer: Ring, holes: Ring[], state: FootprintState, width = 34, height = 26): SVGSVGElement {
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

/** The icon of a state: one solid block in the building, a block next to an outlined one for its own building, a dashed block when left out. */
function composeGlyph(state: FootprintState): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 16 14');
  const block = (x: number, width: number, fill: string, dash?: string) => {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', String(x));
    rect.setAttribute('y', '1.5');
    rect.setAttribute('width', String(width));
    rect.setAttribute('height', '11');
    rect.setAttribute('rx', '1.5');
    rect.setAttribute('fill', fill);
    rect.setAttribute('stroke', STATE_COLORS[state]);
    rect.setAttribute('stroke-width', '1.5');
    if (dash) rect.setAttribute('stroke-dasharray', dash);
    svg.appendChild(rect);
  };
  if (state === 'in') block(1.5, 13, THUMB_FILL.in);
  else if (state === 'own') {
    block(1.5, 6, THUMB_FILL.own);
    block(9, 5.5, 'none');
  } else block(1.5, 13, 'none', '2.5 2');
  return svg;
}

/** Icon buttons side by side, one per state. The chosen one takes the color of its state. */
function composeStateButtons(label: string, states: FootprintState[], current: FootprintState, onPick: (state: FootprintState) => void, disabled = false) {
  const group = make('span', { flex: 'none', display: 'inline-flex', border: `1px solid ${INK.line}`, borderRadius: '6px', overflow: 'hidden', opacity: disabled ? '0.4' : '1' });
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  states.forEach((state, index) => {
    const chosen = state === current;
    const button = make('button', {
      width: '30px',
      height: '26px',
      display: 'grid',
      placeItems: 'center',
      padding: '0',
      border: '0',
      borderLeft: index ? `1px solid ${INK.line}` : '0',
      background: chosen ? TINT[state] : 'transparent',
      boxShadow: chosen ? `inset 0 -2px 0 ${STATE_COLORS[state]}` : 'none',
      cursor: disabled ? 'not-allowed' : 'pointer',
    });
    button.appendChild(composeGlyph(state));
    button.title = STATE_NAMES[state];
    button.setAttribute('aria-label', STATE_NAMES[state]);
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(chosen));
    button.disabled = disabled;
    button.addEventListener('click', () => onPick(state));
    group.appendChild(button);
  });
  return group;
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

/** A one-line note under a row: a dot in the color of the state, then what the choice does. */
function composeEffect(text: string, color: string, indent = 42) {
  const line = make('div', { display: 'flex', gap: '6px', alignItems: 'baseline', color: INK.muted, fontSize: '12px', margin: `-2px 0 0 ${indent}px` });
  line.append(make('span', { flex: 'none', width: '7px', height: '7px', borderRadius: '50%', background: color }), make('span', { minWidth: '0' }, text));
  return line;
}

interface RowSpec {
  focusKey: string;
  thumb: SVGSVGElement;
  title: string;
  detail: string;
  control: HTMLElement;
  link?: HTMLElement;
  nested?: boolean;
  quiet?: boolean;
}

/** One line for one footprint: its shape, its size, and the buttons for its state. Hovering it highlights it on the map. */
function composeRow(spec: RowSpec) {
  const resting = spec.quiet ? 'transparent' : INK.row;
  const row = make('div', {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    background: resting,
    border: spec.quiet ? `1px solid ${INK.line}` : '1px solid transparent',
    borderRadius: '6px',
    padding: spec.quiet ? '3px 8px' : '5px 8px',
    opacity: spec.quiet ? '0.7' : '1',
    position: 'relative',
    marginLeft: spec.nested ? '16px' : '0',
  });
  row.setAttribute('data-focus-key', spec.focusKey);
  row.setAttribute('data-rest', resting);
  if (spec.quiet) row.setAttribute('data-quiet', '');
  if (spec.nested) {
    row.appendChild(make('span', { position: 'absolute', left: '-9px', top: '-4px', height: 'calc(50% + 4px)', width: '9px', boxSizing: 'border-box', borderLeft: `2px solid ${INK.line}`, borderBottom: `2px solid ${INK.line}`, borderBottomLeftRadius: '6px' }));
  }
  const text = make('div', { flex: '1', minWidth: '0', lineHeight: '1.25' });
  text.append(
    make('div', { fontWeight: '600' }, spec.title),
    make('div', { color: INK.muted, fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, spec.detail),
  );
  row.append(spec.thumb, text);
  if (spec.link) row.appendChild(spec.link);
  row.appendChild(spec.control);
  row.addEventListener('mouseenter', () => {
    compose.focus = spec.focusKey;
    row.style.background = INK.rowHigh;
    if (spec.quiet) row.style.opacity = '1';
  });
  row.addEventListener('mouseleave', () => {
    compose.focus = null;
    row.style.background = resting;
    if (spec.quiet) row.style.opacity = '0.7';
  });
  return row;
}

/**
 * Highlights the row of a footprint, for when the cursor is over it on the map, and scrolls the row into
 * view. The panel is not drawn again, so a hover on the map costs nothing.
 */
export function composeHighlightRow(key: string | null) {
  const panel = compose.panel;
  if (!panel) return;
  panel.querySelectorAll<HTMLElement>('[data-focus-key]').forEach((row) => {
    const on = key !== null && row.getAttribute('data-focus-key') === key;
    row.style.background = on ? INK.rowHigh : row.getAttribute('data-rest') || INK.row;
    if (row.hasAttribute('data-quiet')) row.style.opacity = on ? '1' : '0.7';
    if (on) row.scrollIntoView({ block: 'nearest' });
  });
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

/** What will happen, in plain words, one block per building. It lives in the footer, so it is always in view. */
function composeOutcome(plan: Plan | null) {
  const box = make('div', { display: 'flex', flexDirection: 'column', gap: '5px' });
  if (!plan || !plan.buildings.length) {
    box.appendChild(make('div', { color: INK.muted }, plan && plan.notes[0] ? plan.notes[0] : 'Nothing to map. Choose at least one footprint.'));
    return box;
  }
  plan.buildings.slice(0, 2).forEach((building, index) => {
    const tagsOnly = Boolean(building.existing && building.existing.action === 'tags');
    const shape = tagsOnly && building.existing ? building.existing.ring : building.outline.ring;
    const holes = tagsOnly ? [] : building.outline.holes || [];
    const area = Math.round(ringArea(shape) - holes.reduce((sum, hole) => sum + ringArea(hole), 0));
    const height = building.outline.tags.height;
    const partCount = building.parts.length + (building.ground ? 1 : 0);
    const line = tagsOnly
      ? 'Existing building, shape unchanged'
      : `${plan.buildings.length > 1 ? `Building ${index + 1} · ` : ''}${area} m² · ${height ? `${height} m` : 'no height'} · ${building.flat || !partCount ? 'no parts' : `${partCount} part${partCount === 1 ? '' : 's'}`}`;
    const address = composeAddressLine(building.outline.tags);
    const item = make('div', { display: 'flex', gap: '8px', alignItems: 'center' });
    const text = make('div', { minWidth: '0' });
    text.appendChild(make('div', null, line));
    if (address) text.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, address));
    item.append(composeThumb(shape, holes, tagsOnly || building.main ? 'in' : 'own', 30, 22), text);
    box.appendChild(item);
  });
  if (plan.buildings.length > 2) box.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, `+ ${plan.buildings.length - 2} more`));
  return box;
}

const modeState = (mode: string): FootprintState => (mode === 'in' ? 'in' : mode === 'apart' ? 'own' : 'out');
const stateMode = (state: FootprintState) => (state === 'in' ? 'in' : state === 'own' ? 'apart' : 'ignore');
const ALL_STATES: FootprintState[] = ['in', 'own', 'out'];

/** One base on one line, then the footprints standing on it, each on a line. Parts of a left-out base are not listed. */
function composeBaseRows(section: HTMLElement, entry: BaseEntry, where: string, isRoot: boolean) {
  const mode = compose.mode.get(entry.item.key) ?? 'ignore';
  const state = modeState(mode);
  const left = mode === 'ignore';
  const usual: FootprintState = isRoot ? 'in' : 'out';
  const house = houseNumberOf(entry.item);
  const named = state !== usual ? ` · ${STATE_NAMES[state].toLowerCase()}` : '';
  const hidden = left && entry.parts.length ? `, ${entry.parts.length} part${entry.parts.length === 1 ? '' : 's'}` : '';
  const link = entry.promoted
    ? composeIconButton('↓', 'Use as part again: this footprint is mapped as a building of its own.', () => {
        composeTogglePromoted(entry.item.key);
        composeRefresh();
      })
    : undefined;
  section.appendChild(
    composeRow({
      focusKey: entry.item.key,
      thumb: composeThumb(entry.item.ring, [], state),
      title: `${composeHeightLabel(entry.item)}, ${Math.round(entry.item.area)} m²`,
      detail: `${entry.item.code}${house ? `, no. ${house}` : ''}${where ? `, ${where}` : ''}${hidden}${named}`,
      control: composeStateButtons(`Footprint ${composeHeightLabel(entry.item)}`, ALL_STATES, state, (picked) => {
        compose.mode.set(entry.item.key, stateMode(picked));
        composeRefresh();
      }),
      link,
      quiet: left && !isRoot,
    }),
  );
  if (isRoot && left) section.appendChild(composeEffect('Not mapped.', STATE_COLORS.out));
  if (!isRoot && mode === 'in') section.appendChild(composeEffect('Joins the main building as part of one outline.', STATE_COLORS.in));
  if (left) return;

  entry.parts.forEach((part) => {
    const kind = CONFIG.partKinds[part.code] || 'part';
    const optional = partUse(part.code) === 'optional';
    const split = compose.split.has(part.key);
    const included = compose.include.has(part.key);
    const partState: FootprintState = split ? 'own' : included ? 'in' : 'out';
    const rest = ringDifference(entry.item.ring, part.ring);
    const lost = Math.round(part.area);
    const cut = compose.cut.has(part.key) && partState === 'out';
    const promote = composeIconButton('↑', 'Use as building: map this footprint as the building, for when the footprint it stands on is only the lot or yard.', (event) => {
      event.preventDefault();
      compose.split.delete(part.key);
      composeTogglePromoted(part.key);
      composeRefresh();
    });
    const partNamed = partState === 'own' || (partState === 'out' && !optional) ? ` · ${STATE_NAMES[partState].toLowerCase()}` : optional && partState === 'out' ? ', off by default' : '';
    section.appendChild(
      composeRow({
        focusKey: part.key,
        thumb: composeThumb(part.ring, [], partState, 30, 22),
        title: `${composeHeightLabel(part)}, ${lost} m²`,
        detail: `${part.code}, ${kind}${partNamed}`,
        control: composeStateButtons(`${part.code} ${composeHeightLabel(part)}`, ALL_STATES, partState, (picked) => {
          if (picked === 'in') {
            compose.include.add(part.key);
            compose.split.delete(part.key);
            compose.cut.delete(part.key);
          } else if (picked === 'own') {
            compose.split.add(part.key);
            compose.include.delete(part.key);
            compose.cut.delete(part.key);
          } else {
            compose.include.delete(part.key);
            compose.split.delete(part.key);
          }
          composeRefresh();
        }),
        link: promote,
        nested: true,
      }),
    );
    if (partState === 'out') {
      const holder = make('div', { margin: '-2px 0 0 42px' });
      holder.appendChild(
        composeChip('Also cut it out of the outline', cut, () => {
          if (cut) compose.cut.delete(part.key);
          else compose.cut.add(part.key);
          composeRefresh();
        }, { disabled: !rest && !cut, title: !rest && !cut ? 'Only a part against the edge of its base can be cut out.' : 'Leave the footprint out of the map and also cut it from the outline of its base.' }),
      );
      section.appendChild(holder);
      if (cut) section.appendChild(composeEffect(`Not mapped. The outline loses ${lost} m².`, STATE_COLORS.out, 58));
    } else if (partState === 'own') {
      section.appendChild(composeEffect(rest ? `Cut from the base, as a building of its own. The base outline loses ${lost} m².` : 'Only a part against the edge of its base can be its own building.', STATE_COLORS.own, 58));
    }
  });
}

function composeFootprints(panel: HTMLElement) {
  const section = composeSection(panel, 'Footprints');
  const root =
    compose.bases.find((entry) => entry.item.key === compose.primaryKey) ||
    compose.bases.find((entry) => entry.parts.some((part) => part.key === compose.primaryKey)) ||
    compose.bases[0];
  if (root) composeBaseRows(section, root, 'where you clicked', true);
  const others = compose.bases.filter((entry) => entry !== root);
  if (others.length) {
    section.appendChild(make('div', { margin: '4px 0 0', fontSize: '12px', fontWeight: '600', color: INK.muted }, 'Nearby'));
    others.forEach((entry) => composeBaseRows(section, entry, `${Math.round(entry.item.distance)} m away`, false));
  }
}

/** The options as chips: one line or two, instead of a row for each. */
function composeOptions(panel: HTMLElement, plan: Plan | null) {
  const section = composeSection(panel, 'Options');
  const chips = make('div', { display: 'flex', flexWrap: 'wrap', gap: '6px' });
  const reasons: string[] = [];
  chips.appendChild(
    composeChip('One building', compose.flat, () => {
      compose.flat = !compose.flat;
      composeRefresh();
    }, { title: 'Map the building without building:part ways.' }),
  );
  chips.appendChild(
    composeChip('Address, name, levels', compose.tags, () => {
      compose.tags = !compose.tags;
      composeRefresh();
    }, { title: 'Write address, name and floors on the building.' }),
  );
  if (plan && plan.unionInfo && plan.unionInfo.shown) {
    chips.appendChild(
      composeChip('Merge bases', compose.unionBases && !compose.flat, () => {
        compose.unionBases = !compose.unionBases;
        composeRefresh();
      }, { disabled: compose.flat, title: 'Merge the bases into one body.' }),
    );
    if (compose.unionBases && !compose.flat && plan.unionInfo.height) {
      const height = plan.unionInfo.height;
      height.options.forEach((option) =>
        chips.appendChild(
          composeChip(`${option} m`, option === height.value, () => {
            compose.unionHeight = option;
            composeRefresh();
          }, { value: true, title: 'Height of the merged body.' }),
        ),
      );
    }
  }
  compose.groups.forEach((group) => {
    const info = plan && plan.groupInfo.get(group.id);
    if (!info) return;
    const enabled = info.enabled && !compose.flat;
    const label = `Merge ${info.count} roof pieces`;
    const reason = !enabled && !compose.flat ? info.reason : '';
    if (reason) reasons.push(`${label}: ${reason}`);
    const chip = composeChip(label, info.on && enabled, () => {
      compose.groupOn.set(group.id, !(info.on && enabled));
      composeRefresh();
    }, { disabled: !enabled, title: reason || `Merge the roof pieces (${info.heights.join(', ')} m) that touch across a wall.` });
    chip.addEventListener('mouseenter', () => {
      compose.focus = group.id;
    });
    chip.addEventListener('mouseleave', () => {
      compose.focus = null;
    });
    chips.appendChild(chip);
    // The heights sit beside the chip they belong to, so nothing opens or closes.
    if (enabled && info.on) {
      info.heights.forEach((option) =>
        chips.appendChild(
          composeChip(`${option} m`, option === info.height, () => {
            compose.groupHeight.set(group.id, option);
            composeRefresh();
          }, { value: true, title: 'Height of the merged roof piece.' }),
        ),
      );
    }
  });
  section.appendChild(chips);
  if (plan && plan.unionInfo && plan.unionInfo.holes && plan.unionInfo.holes.length) {
    section.appendChild(
      make('div', { color: INK.warn, fontSize: '12px' }, `The bases enclose a hole (${plan.unionInfo.holes.map((area) => `${area} m²`).join(', ')}). The outline becomes a multipolygon.`),
    );
  }
  reasons.forEach((reason) => section.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, reason)));
}

const EXISTING_LABELS: Record<string, string> = { update: 'Update outline', parts: 'Add as parts', create: 'New building', tags: 'Tags only' };

/** What to do about a building that is already mapped where the new one goes. */
function composeExisting(panel: HTMLElement, plan: Plan | null) {
  const main = plan && plan.buildings.find((building) => building.main && building.existing);
  if (!main) return;
  const section = composeSection(panel, 'Building already here');
  const existing = main.existing as ExistingPlan;
  const grid = make('div', { display: 'grid', gridTemplateColumns: '1fr 1fr', border: `1px solid ${INK.line}`, borderRadius: '6px', overflow: 'hidden' });
  grid.setAttribute('role', 'radiogroup');
  grid.setAttribute('aria-label', 'Building already here');
  main.options.forEach((option, index) => {
    const chosen = existing.action === option.value;
    const button = make('button', {
      padding: '5px 4px',
      border: '0',
      borderLeft: index % 2 ? `1px solid ${INK.line}` : '0',
      borderTop: index > 1 ? `1px solid ${INK.line}` : '0',
      background: chosen ? TINT.in : 'transparent',
      boxShadow: chosen ? `inset 0 -2px 0 ${STATE_COLORS.in}` : 'none',
      color: chosen ? '#fff' : INK.muted,
      font: `${chosen ? '600' : '400'} 12px system-ui, sans-serif`,
      cursor: option.enabled ? 'pointer' : 'not-allowed',
      opacity: option.enabled ? '1' : '0.4',
    }, EXISTING_LABELS[option.value] || option.label);
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(chosen));
    button.disabled = !option.enabled;
    button.title = option.enabled ? option.label : option.reason || option.label;
    button.addEventListener('click', () => {
      compose.existingAction = option.value;
      composeRefresh();
    });
    grid.appendChild(button);
  });
  section.appendChild(grid);
  const chosen = main.options.find((option) => option.value === existing.action);
  section.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, chosen ? chosen.label : 'Choose what to do with it.'));
  const unavailable = main.options.filter((option) => !option.enabled && option.reason);
  unavailable.forEach((option) => section.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, `${EXISTING_LABELS[option.value] || option.label}: ${option.reason}`)));
  if (existing.action === 'update' && existing.olds.length) {
    const holder = make('div', { display: 'flex', gap: '6px', flexWrap: 'wrap' });
    holder.appendChild(
      composeChip(`Remove its ${existing.olds.length} old part${existing.olds.length === 1 ? '' : 's'}`, existing.removeParts, () => {
        compose.removeParts = !existing.removeParts;
        composeRefresh();
      }, { disabled: compose.flat, title: compose.flat ? 'Always removed without parts.' : 'Delete the parts the building has now.' }),
    );
    section.appendChild(holder);
  }
}

/** The address line with an Edit link that opens its fields as chips. */
function composeAddress(panel: HTMLElement, plan: Plan | null) {
  const section = composeSection(panel);
  const withAddress = plan && plan.buildings.find((building) => building.address);
  const line = make('div', { display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'baseline' });
  const label = make('span', { minWidth: '0' }, 'Address and name ');
  if (!compose.tags) {
    label.appendChild(make('small', { color: INK.muted }, 'off: only the shape, building and source tags are written'));
    line.appendChild(label);
    section.appendChild(line);
    return;
  }
  if (!withAddress) {
    label.appendChild(make('small', { color: INK.muted }, 'the cadastre has none for these footprints'));
    line.appendChild(label);
    section.appendChild(line);
    return;
  }
  const record = withAddress.address as AddressRecord;
  label.appendChild(make('small', { color: INK.muted }, composeAddressLine(withAddress.outline.tags) || 'nothing selected'));
  line.append(
    label,
    composeLink(addressOpen ? 'Done' : 'Edit', 'Choose which address fields are written.', () => {
      addressOpen = !addressOpen;
      composeRefresh();
    }),
  );
  section.appendChild(line);
  if (addressOpen) {
    const fields: [string, string, string | number | null | undefined][] = [
      ['street', 'Street', record.street],
      ['number', 'Number', record.number],
      ['suburb', 'Suburb', record.suburb],
      ['city', 'City', `${CONFIG.city}${CONFIG.state ? `, ${CONFIG.state}` : ''}`],
      ['postcode', 'Postcode', record.postcode],
      ['levels', 'Floors', record.levels],
      ['name', 'Name', record.name],
    ];
    const chips = make('div', { display: 'flex', flexWrap: 'wrap', gap: '6px' });
    fields.forEach(([key, name, value]) => {
      if (!value) return;
      chips.appendChild(
        composeChip(`${name}: ${value}`, Boolean(compose.fields[key]), () => {
          compose.fields[key] = !compose.fields[key];
          composeRefresh();
        }, { title: name }),
      );
    });
    section.appendChild(chips);
  }
  const taken = withAddress.existing && withAddress.existing.way ? (withAddress.existing.relation || withAddress.existing.way).tags : null;
  if (taken) {
    const clash = Object.entries(withAddress.outline.tags).filter(([key, value]) => FILL_KEYS.includes(key) && taken[key] && taken[key] !== value).map(([key]) => key);
    if (clash.length) section.appendChild(make('div', { color: INK.warn, fontSize: '12px' }, `The building here already has a different ${clash.join(', ')}. It is kept.`));
  }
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

  // Only the body scrolls. What will happen, and the apply button, stay on screen below it.
  const body = make('div', { flex: '1 1 auto', minHeight: '0', overflowY: 'auto' });
  body.setAttribute('data-body', '');
  panel.appendChild(body);
  composeShortcuts(body, plan);
  composeFootprints(body);
  composeOptions(body, plan);
  composeExisting(body, plan);
  composeAddress(body, plan);
  if (plan && plan.notes.length) {
    const notes = composeSection(body);
    plan.notes.forEach((note) => notes.appendChild(make('div', { color: INK.warn }, note)));
  }

  const foot = make('div', { flex: 'none', display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 14px 12px', borderTop: `1px solid ${INK.line}`, background: INK.slab });
  foot.appendChild(composeOutcome(plan));
  const actions = make('div', { display: 'flex', gap: '8px' });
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
  actions.append(cancel, apply);
  foot.appendChild(actions);
  panel.appendChild(foot);
  body.scrollTop = scrolled;
  if (!compose.checked) {
    compose.checked = true;
    composeSelfCheck();
  }
}
