import { composeActive, composeCanReshape, composeCanStandAlone, composeChildren, composeLosses, composeOwners, composePartState, composeSetBase, composeSetPart, composeSplit, composeStandAlone, composeToggle, composeUnsplit } from './choices.js';
import type { Losses } from './choices.js';
import { composeDraw } from './draw.js';
import { composeClose } from './execute.js';
import { composePlan } from './plan.js';
import { composePlanFor, composeShortcutApply, shortcutState } from './shortcuts.js';
import type { ShortcutKind } from './shortcuts.js';
import { BUILDING_COLORS, buildingColor, buildingName, compose } from './state.js';
import { CONFIG, VERSION } from '../config.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { ringArea } from '../geometry/local.js';
import { mapNodeOf } from '../gestures/events.js';
import { SVG_NS } from '../gestures/preview.js';
import { FILL_KEYS } from '../osm/address-tags.js';
import type { AddressField, FieldCheck } from '../osm/nearby.js';
import { heightValue } from '../osm/tags.js';
import type { Candidate, Ring, Tags } from '../types.js';
import type { AddressRecord, ExistingPlan, Plan } from './types.js';

// Panel. Every style goes through element.style, which a page policy on inline style
// elements does not block. The panel has three parts: the title, a body that scrolls (presets,
// footprints, options, address) and a footer that never scrolls (what will happen, and Apply).
//
// The color is the building, on the map and here: blue is the main building, green the first one split off, then
// pink and yellow. Grey is not mapped and red is cut out of an outline.

/** The colors of the panel. */
const INK = { slab: '#171b21', row: '#20262e', rowHigh: '#2a323d', line: '#333c48', text: '#e8ecf1', muted: '#9aa5b3', warn: '#ffb340' };

/** What a footprint is in: not mapped, a building by its number, or cut out of an outline. */
type Tone = number | 'cut';

const TONE_BACKGROUND: Record<string, string> = {
  '0': 'rgba(142,152,166,0.2)',
  '1': 'rgba(77,163,255,0.22)',
  '2': 'rgba(47,211,160,0.22)',
  '3': 'rgba(255,159,208,0.22)',
  '4': 'rgba(230,211,79,0.22)',
  cut: 'rgba(255,69,58,0.2)',
};

const toneColor = (tone: Tone) => (tone === 'cut' ? BUILDING_COLORS.cut : tone === 0 ? BUILDING_COLORS['0'] : buildingColor(tone));
const toneBackground = (tone: Tone) => TONE_BACKGROUND[tone === 'cut' ? 'cut' : String(Math.min(tone, 4))];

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
  // What each part is, and not how it got there: a part chosen for and put back as it was is no change.
  const parts = compose.bases.flatMap((entry) => entry.parts).map((part) => `${part.key}=${composePartState(part.key)}`).sort().join(',');
  return [
    entries(compose.mode), parts, entries(compose.addressChoice),
    compose.flat, compose.tags, compose.keepHoles, compose.unionBases, compose.unionHeight, entries(compose.groupOn), entries(compose.groupHeight),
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
  const blue = buildingColor(1);
  const chip = make('button', {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: options.value ? '3px 9px' : '3px 10px',
    border: `1px solid ${pressed ? blue : INK.line}`,
    borderRadius: '999px',
    background: pressed ? toneBackground(1) : 'transparent',
    color: pressed ? INK.text : INK.muted,
    font: '12px system-ui, sans-serif',
    cursor: options.disabled ? 'not-allowed' : 'pointer',
    opacity: options.disabled ? '0.4' : '1',
    textAlign: 'left',
  });
  if (!options.value) {
    chip.appendChild(make('span', { flex: 'none', width: '8px', height: '8px', borderRadius: '50%', boxSizing: 'border-box', border: `1.5px solid ${pressed ? blue : INK.muted}`, background: pressed ? blue : 'transparent' }));
  }
  chip.appendChild(make('span', null, label));
  chip.setAttribute('aria-pressed', String(pressed));
  chip.disabled = Boolean(options.disabled);
  if (options.title) chip.title = options.title;
  chip.addEventListener('click', onClick);
  return chip;
}

/** A quiet text button, for a secondary action in a line. */
export function composeLink(label: string, title: string, onClick: (event: Event) => void, state: { active?: boolean; disabled?: boolean } = {}) {
  const button = make('button', {
    padding: '0',
    border: '0',
    background: 'none',
    color: buildingColor(1),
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

/**
 * A small drawing of a footprint in the color of its building: solid, with a light fill. A footprint that is not
 * mapped is dashed grey. Holes are cut out of the shape.
 */
export function composeThumb(outer: Ring, holes: Ring[], tone: Tone, width = 34, height = 26): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('aria-hidden', 'true');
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
  const out = tone === 0;
  const shape = document.createElementNS(SVG_NS, 'path');
  shape.setAttribute('d', [outer, ...holes].map(path).join(''));
  shape.setAttribute('fill-rule', 'evenodd');
  shape.setAttribute('fill', out ? 'rgba(142,152,166,0.10)' : toneColor(tone));
  if (!out) shape.setAttribute('fill-opacity', '0.3');
  shape.setAttribute('stroke', toneColor(tone));
  shape.setAttribute('stroke-width', '1.6');
  shape.setAttribute('stroke-linejoin', 'round');
  if (out) shape.setAttribute('stroke-dasharray', '3 2.5');
  svg.appendChild(shape);
  return svg;
}

type GlyphKind = 'in' | 'out' | 'cut' | 'split' | 'undo' | 'own';

/**
 * The icons. One solid block is in the building, a dashed block is left out, a solid block with a dashed notch is
 * cut out of the outline, a solid block beside an outlined one is a split, and the arrow takes a split back.
 */
function composeGlyph(kind: GlyphKind, color: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 16 14');
  svg.setAttribute('aria-hidden', 'true');
  const add = (tag: string, attributes: Record<string, string>) => {
    const node = document.createElementNS(SVG_NS, tag);
    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
    svg.appendChild(node);
  };
  const block = (x: number, width: number, fill: string, dash?: string) =>
    add('rect', {
      x: String(x),
      y: '1.5',
      width: String(width),
      height: '11',
      rx: '1.5',
      fill,
      ...(fill !== 'none' ? { 'fill-opacity': '0.35' } : {}),
      stroke: color,
      'stroke-width': '1.5',
      ...(dash ? { 'stroke-dasharray': dash } : {}),
    });
  if (kind === 'in') block(1.5, 13, color);
  else if (kind === 'out') block(1.5, 13, 'none', '2.5 2');
  else if (kind === 'own') {
    // A solid block over a dashed one: the part is the building and what it stood on is left out.
    block(1.5, 13, 'none', '2.5 2');
    add('rect', { x: '5', y: '4', width: '6', height: '6', rx: '1', fill: color, 'fill-opacity': '0.35', stroke: color, 'stroke-width': '1.5' });
  } else if (kind === 'split') {
    block(1.5, 6, color);
    block(9, 5.5, 'none');
  } else if (kind === 'cut') {
    const blue = buildingColor(1);
    add('path', { d: 'M1.5 3 a1.5 1.5 0 0 1 1.5-1.5 H7 V7.5 H14.5 V11 a1.5 1.5 0 0 1-1.5 1.5 H3 a1.5 1.5 0 0 1-1.5-1.5 Z', fill: blue, 'fill-opacity': '0.35', stroke: blue, 'stroke-width': '1.5' });
    add('rect', { x: '8', y: '1.5', width: '6.5', height: '6', rx: '1', fill: 'none', stroke: color, 'stroke-width': '1.5', 'stroke-dasharray': '2 1.6' });
  } else {
    add('path', { d: 'M6 3 2 7l4 4M2 7h8a4 4 0 0 1 0 6', fill: 'none', stroke: color, 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  }
  return svg;
}

interface StateOption {
  state: 'in' | 'out' | 'cut';
  name: string;
}

const STATE_TONE: Record<StateOption['state'], Tone> = { in: 1, out: 0, cut: 'cut' };

/** Icon buttons side by side, one per state. The chosen one takes the color of its state. */
function composeStateButtons(label: string, options: StateOption[], current: StateOption['state'], onPick: (state: StateOption['state']) => void) {
  const group = make('span', { flex: 'none', display: 'inline-flex', border: `1px solid ${INK.line}`, borderRadius: '6px', overflow: 'hidden' });
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  options.forEach((option, index) => {
    const chosen = option.state === current;
    const tone = STATE_TONE[option.state];
    const color = toneColor(tone);
    const button = make('button', {
      width: '30px',
      height: '26px',
      display: 'grid',
      placeItems: 'center',
      padding: '0',
      border: '0',
      borderLeft: index ? `1px solid ${INK.line}` : '0',
      background: chosen ? toneBackground(tone) : 'transparent',
      boxShadow: chosen ? `inset 0 -2px 0 ${color}` : 'none',
      cursor: 'pointer',
    });
    button.appendChild(composeGlyph(option.state, color));
    button.title = option.name;
    button.setAttribute('aria-label', option.name);
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(chosen));
    button.addEventListener('click', () => onPick(option.state));
    group.appendChild(button);
  });
  return group;
}

/** An action button next to the states: split a part off, or take a split back. Dashed, in the color of the building it leads to. */
function composeActionButton(kind: 'split' | 'undo' | 'own', tone: Tone, title: string, onClick: () => void) {
  const color = toneColor(tone);
  const button = make('button', {
    width: '30px',
    height: '26px',
    display: 'grid',
    placeItems: 'center',
    padding: '0',
    border: `1px dashed ${color}`,
    borderRadius: '6px',
    background: 'transparent',
    cursor: 'pointer',
  });
  button.appendChild(composeGlyph(kind, color));
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('mouseenter', () => {
    button.style.background = 'rgba(255,255,255,0.06)';
  });
  button.addEventListener('mouseleave', () => {
    button.style.background = 'transparent';
  });
  button.addEventListener('click', onClick);
  return button;
}

/** The place of a split button that cannot be used, dimmed, with the reason when the cursor rests on it. */
function composeRefusedButton(reason: string) {
  const button = make('button', {
    width: '30px',
    height: '26px',
    display: 'grid',
    placeItems: 'center',
    padding: '0',
    border: `1px dashed ${toneColor(0)}`,
    borderRadius: '6px',
    background: 'transparent',
    opacity: '0.35',
    cursor: 'default',
  });
  button.appendChild(composeGlyph('split', toneColor(0)));
  button.title = reason;
  button.setAttribute('aria-label', reason);
  button.setAttribute('aria-disabled', 'true');
  return button;
}

/** Whether what a part stands on is in a building. */
function composeParentActive(item: Candidate) {
  const parent = compose.parent.get(item.key);
  return Boolean(parent && composeActive(parent));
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

interface RowSpec {
  focusKey: string;
  thumb: SVGSVGElement;
  title: HTMLElement;
  detail: string;
  control: HTMLElement;
  /** The color of the building the footprint is in, as a stripe on the left. */
  stripe: string;
  depth: number;
  quiet?: boolean;
  tip: string;
  onCard: () => void;
}

/**
 * One card for one footprint: the stripe of its building, its shape, its size, and the buttons for its state.
 * The card itself is a switch, and hovering it highlights the footprint on the map. A part inside a part is
 * one level deeper for each level.
 */
function composeRow(spec: RowSpec) {
  const resting = spec.quiet ? 'transparent' : INK.row;
  const row = make('div', {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    background: resting,
    border: spec.quiet ? `1px solid ${INK.line}` : '1px solid transparent',
    borderLeft: `3px solid ${spec.stripe}`,
    borderRadius: '6px',
    padding: spec.quiet ? '3px 8px' : '5px 8px',
    opacity: spec.quiet ? '0.7' : '1',
    position: 'relative',
    marginLeft: `${spec.depth * 16}px`,
    cursor: 'pointer',
    transition: 'background 0.15s',
  });
  row.title = spec.tip;
  row.setAttribute('data-focus-key', spec.focusKey);
  row.setAttribute('data-rest', resting);
  if (spec.quiet) row.setAttribute('data-quiet', '');
  if (spec.depth > 0) {
    row.appendChild(make('span', { position: 'absolute', left: '-9px', top: '-4px', height: 'calc(50% + 4px)', width: '9px', boxSizing: 'border-box', borderLeft: `2px solid ${INK.line}`, borderBottom: `2px solid ${INK.line}`, borderBottomLeftRadius: '6px' }));
  }
  const text = make('div', { flex: '1', minWidth: '0', lineHeight: '1.25' });
  text.append(spec.title, make('div', { color: INK.muted, fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, spec.detail));
  row.append(spec.thumb, text, make('span', { flex: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }));
  (row.lastElementChild as HTMLElement).appendChild(spec.control);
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
  // The buttons inside the card do their own thing: only the rest of the card is the switch.
  row.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('button')) return;
    spec.onCard();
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
 * The presets, in the footer just above Apply, as one compact row. Each one applies at once with one change from the
 * defaults, so they are only offered while nothing has been changed. They live in the footer and not in the body so
 * that when they go away nothing that is being clicked moves: the list stays where it is, and only the footer shrinks.
 * Hovering one previews it on the map, in the summary and on the Apply button, without touching the panel state.
 */
function composeShortcutRow(plan: Plan | null, show: (plan: Plan | null) => void): HTMLElement | null {
  const ctx = getContext();
  if (!ctx || composeSignature() !== baseline) return null;
  const row = make('div', { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' });
  row.setAttribute('data-presets', '');
  row.appendChild(make('span', { color: INK.muted, fontSize: '12px' }, 'Apply as'));
  const preview = (kind: ShortcutKind | null) => {
    compose.plan = kind ? composePlanFor(ctx, kind) : composePlan(ctx);
    show(compose.plan);
  };
  const defs: [ShortcutKind, string, string][] = [
    ['flat', 'One building', 'Map the building without parts, and apply now.'],
    ['geometry', 'Geometry only', 'No address, name or levels, and apply now.'],
    ['address', 'Address only', 'Add address, name and levels to the building already mapped, keep its shape, and apply now.'],
    ['update', 'Update existing', 'Give the building already mapped the new outline, and apply now.'],
  ];
  defs.forEach(([kind, label, tip]) => {
    const state = shortcutState(ctx, kind, plan);
    if (!state.shown) return;
    const button = make('button', {
      padding: '3px 10px',
      border: `1px solid ${INK.line}`,
      borderRadius: '999px',
      background: 'transparent',
      color: INK.text,
      cursor: state.enabled ? 'pointer' : 'not-allowed',
      opacity: state.enabled ? '1' : '0.4',
      font: '12px system-ui, sans-serif',
    }, label);
    button.disabled = !state.enabled;
    button.title = state.enabled ? tip : state.reason || tip;
    button.addEventListener('click', () => composeShortcutApply(kind));
    ['mouseenter', 'focus'].forEach((name) => button.addEventListener(name, () => preview(kind)));
    ['mouseleave', 'blur'].forEach((name) => button.addEventListener(name, () => preview(null)));
    row.appendChild(button);
  });
  return row;
}

/** The text of the apply button: what it will do with the choices as they are now. */
export function composeApplyLabel(plan: Plan) {
  if (plan.buildings.every((building) => building.existing && building.existing.action === 'tags')) return 'Add address, keep shape';
  const count = plan.buildings.length;
  return `Apply ${count} building${count === 1 ? '' : 's'}`;
}

/**
 * What will happen, in plain words, one line for each building, in its color. It lives in the footer, so it is always
 * in view, and so do the warnings that stop Apply.
 */
function composeOutcome(plan: Plan | null) {
  const box = make('div', { display: 'flex', flexDirection: 'column', gap: '5px' });
  if (!plan || !plan.buildings.length) {
    if (!plan || !plan.notes.length) box.appendChild(make('div', null, 'Nothing to map. Put a footprint in the building.'));
  } else {
    plan.buildings.slice(0, 4).forEach((building) => {
      const tagsOnly = Boolean(building.existing && building.existing.action === 'tags');
      const shape = tagsOnly && building.existing ? building.existing.ring : building.outline.ring;
      const holes = tagsOnly ? [] : building.outline.holes || [];
      const area = Math.round(ringArea(shape) - holes.reduce((sum, hole) => sum + ringArea(hole), 0));
      const height = building.outline.tags.height;
      const partCount = building.flat ? 0 : building.parts.length;
      const bits = [
        `${area} m²`,
        height ? `${height} m` : 'no height',
        partCount ? `${partCount} part${partCount === 1 ? '' : 's'}` : 'no parts',
        ...(holes.length ? [holes.length === 1 ? '1 hole' : `${holes.length} holes`] : []),
      ];
      const address = composeAddressLine(building.outline.tags);
      const item = make('div', { display: 'flex', gap: '8px', alignItems: 'center' });
      const text = make('div', { minWidth: '0' });
      const line = make('div');
      if (tagsOnly) {
        line.textContent = 'Existing building, shape unchanged';
      } else {
        line.append(make('b', { color: buildingColor(building.number) }, buildingName(building.number)), ` · ${bits.join(' · ')}`);
      }
      text.appendChild(line);
      if (address) text.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, address));
      item.append(composeThumb(shape, holes, tagsOnly ? 1 : building.number, 30, 22), text);
      box.appendChild(item);
    });
    if (plan.buildings.length > 4) box.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, `+ ${plan.buildings.length - 4} more`));
  }
  (plan ? plan.notes : []).forEach((note) => box.appendChild(make('div', { color: INK.warn, fontSize: '12px' }, note)));
  return box;
}

/** The title of a card: the height and the area. When area was taken from the footprint, the original is struck through. */
function composeCardTitle(item: Candidate, losses: Losses, mapped: boolean) {
  // A card that is deep in the tree has little room. The title never loses the area: it breaks after the comma, and the
  // height and the area each stay in one piece.
  const title = make('b', { display: 'block', fontWeight: '600', fontVariantNumeric: 'tabular-nums' });
  const full = Math.round(item.area);
  const now = mapped ? Math.max(0, Math.round(item.area - (losses.lost.get(item.key) || 0))) : full;
  const joined = (text: string) => text.replace(/ /g, ' ');
  title.append(`${joined(composeHeightLabel(item))}, `);
  if (now !== full) title.append(make('s', { color: INK.muted, fontWeight: '400' }, String(full)), ` ${now}`);
  else title.append(String(full));
  title.append(' m²');
  return title;
}

/**
 * The footprints, as a list that follows the buildings. A footprint is listed under what it stands on, one level
 * deeper for each level. A part that is split off is not: it moves up, as a building of its own, with the stripe
 * of its color, and takes with it the parts that stand on it. The parts of a nearby base are listed once the base
 * is in the building.
 */
function composeFootprints(panel: HTMLElement, plan: Plan | null) {
  const section = composeSection(panel, 'Footprints');
  const owner = plan ? plan.owner : composeOwners();
  const losses = composeLosses();
  const next = Math.max(1, ...owner.values()) + 1;
  const root =
    compose.bases.find((entry) => entry.item.key === compose.primaryKey) ||
    compose.bases.find((entry) => entry.parts.some((part) => part.key === compose.primaryKey)) ||
    compose.bases[0];
  const moved: Candidate[] = [];
  const refresh = (change: () => void) => () => {
    change();
    composeRefresh();
  };

  const baseRow = (item: Candidate, isRoot: boolean) => {
    const on = compose.mode.get(item.key) === 'in';
    const tone: Tone = on ? owner.get(item.key) || 1 : 0;
    return composeRow({
      focusKey: item.key,
      thumb: composeThumb(item.ring, [], tone),
      title: composeCardTitle(item, losses, on),
      detail: `${item.code}, base`,
      control: composeStateButtons(
        `Footprint ${composeHeightLabel(item)}`,
        [{ state: 'in', name: 'In the building' }, { state: 'out', name: 'Leave out' }],
        on ? 'in' : 'out',
        (state) => refresh(() => composeSetBase(item.key, state === 'in'))(),
      ),
      stripe: toneColor(tone),
      depth: 0,
      quiet: !on && !isRoot,
      tip: on ? 'Click the card to leave it out' : 'Click the card to map it',
      onCard: refresh(() => composeToggle(item)),
    });
  };

  const partRow = (item: Candidate, depth: number) => {
    const state = composePartState(item.key);
    const split = state === 'split';
    const mapped = state === 'in' || split;
    const tone: Tone = state === 'cut' ? 'cut' : mapped ? owner.get(item.key) || 1 : 0;
    const reshape = composeCanReshape(item);
    let control: HTMLElement;
    if (split) {
      control = composeActionButton('undo', owner.get(item.key) || 2, 'Back to a part', refresh(() => composeUnsplit(item.key, 'out')));
    } else {
      const options: StateOption[] = [{ state: 'in', name: parentActiveName(item) }, { state: 'out', name: 'Leave out' }];
      if (reshape) options.push({ state: 'cut', name: 'Leave out and cut it out of the outline: the building loses this area' });
      const holder = make('span', { display: 'inline-flex', alignItems: 'center', gap: '4px' });
      holder.appendChild(
        composeStateButtons(`${item.code} ${composeHeightLabel(item)}`, options, state === 'cut' ? 'cut' : state === 'in' ? 'in' : 'out', (picked) => refresh(() => composeSetPart(item.key, picked))()),
      );
      if (reshape) {
        holder.appendChild(composeActionButton('split', next, 'Split off: make it a building of its own', refresh(() => composeSplit(item.key))));
      } else if (composeParentActive(item)) {
        holder.appendChild(composeRefusedButton('Cannot be split off or cut out: it is not against the edge of the footprint it stands on, so what is left would not be one shape.'));
      }
      if (composeCanStandAlone(item)) {
        holder.appendChild(composeActionButton('own', next, 'Use it as the building: what it stands on is left out, and nothing is cut out of it', refresh(() => composeStandAlone(item.key))));
      }
      control = holder;
    }
    return composeRow({
      focusKey: item.key,
      thumb: composeThumb(item.ring, [], state === 'cut' ? 0 : tone),
      title: composeCardTitle(item, losses, mapped),
      detail: `${item.code}, ${split ? 'building' : 'part'}`,
      control,
      stripe: toneColor(tone),
      depth,
      tip: mapped ? 'Click the card to leave it out' : 'Click the card to map it',
      onCard: refresh(() => composeToggle(item)),
    });
  };

  /** Whether what a part stands on is in a building, for the name of its first icon. */
  const parentActiveName = (item: Candidate) => {
    const parent = compose.parent.get(item.key);
    const on = parent ? (compose.mode.has(parent) ? compose.mode.get(parent) === 'in' : ['in', 'split'].includes(composePartState(parent))) : false;
    return on ? 'In the building' : 'Map it as the building';
  };

  const tree = (item: Candidate, depth: number, isRoot: boolean, isBase: boolean) => {
    section.appendChild(isBase ? baseRow(item, isRoot) : partRow(item, depth));
    const open = isBase ? isRoot || compose.mode.get(item.key) === 'in' : ['in', 'split'].includes(composePartState(item.key));
    if (!open) return;
    composeChildren(item.key).forEach((child) => {
      if (composePartState(child.key) === 'split') moved.push(child);
      else tree(child, depth + 1, false, false);
    });
  };
  const group = (item: Candidate, isRoot: boolean) => {
    tree(item, 0, isRoot, true);
    while (moved.length) tree(moved.shift() as Candidate, 0, false, false);
  };

  if (root) group(root.item, true);
  const others = compose.bases.filter((entry) => entry !== root);
  if (others.length) {
    section.appendChild(make('div', { margin: '4px 0 0', fontSize: '12px', fontWeight: '600', color: INK.muted }, 'Nearby, to join the building'));
    others.forEach((entry) => group(entry.item, false));
  }
}

/** The options as chips: one line or two, instead of a row for each. */
function composeOptions(panel: HTMLElement, plan: Plan | null) {
  const section = composeSection(panel, 'Options');
  const chips = make('div', { display: 'flex', flexWrap: 'wrap', gap: '6px' });
  const reasons: string[] = [];
  chips.appendChild(
    composeChip('One building, no parts', compose.flat, () => {
      compose.flat = !compose.flat;
      composeRefresh();
    }, { title: 'Map every building without building:part ways.' }),
  );
  chips.appendChild(
    composeChip('Address, name, levels', compose.tags, () => {
      compose.tags = !compose.tags;
      composeRefresh();
    }, { title: 'Write address, name and floors on the building.' }),
  );
  const merging = Boolean(plan && plan.unionInfo && plan.unionInfo.shown);
  const closedIn = Boolean(plan && plan.unionInfo && plan.unionInfo.holes && plan.unionInfo.holes.length);
  if (plan && plan.unionInfo && merging) {
    chips.appendChild(
      composeChip('Merge bases', compose.unionBases && !compose.flat, () => {
        compose.unionBases = !compose.unionBases;
        composeRefresh();
      }, { disabled: compose.flat, title: 'Merge the bases of the building into one body.' }),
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
  if (closedIn) {
    chips.appendChild(
      composeChip('Keep courtyard as a hole', compose.keepHoles, () => {
        compose.keepHoles = !compose.keepHoles;
        composeRefresh();
      }, { title: 'The bases close in a courtyard. Off fills it in.' }),
    );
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
  if (!merging && !closedIn) {
    section.appendChild(make('p', { margin: '0', color: INK.muted, fontSize: '12px' }, 'More options appear when two bases join or when bases close in a courtyard.'));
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
      background: chosen ? toneBackground(1) : 'transparent',
      boxShadow: chosen ? `inset 0 -2px 0 ${buildingColor(1)}` : 'none',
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

const FIELD_LABELS: Record<AddressField, string> = { street: 'Street', suburb: 'Suburb', city: 'City', state: 'State', postcode: 'Postcode' };

/** The state is written with the city, so it follows the same switch. */
const fieldOn = (field: AddressField) => Boolean(field === 'state' ? compose.fields.city : compose.fields[field]);

/**
 * What the map says about the address, the way the address field of iD does: the streets and the other values that
 * are near the building. A value that the map spells another way is written the map's way. A value the map does not
 * have, while it has others, is marked, with the values near the building to pick instead.
 */
function composeAddressChecks(section: HTMLElement, checks: FieldCheck[]) {
  const shown = checks.filter((check) => fieldOn(check.field) && check.chosen && (check.status === 'differs' || check.source === 'user'));
  shown.forEach((check) => {
    const box = make('div', { display: 'flex', flexDirection: 'column', gap: '4px' });
    const chosen = check.source === 'user';
    box.appendChild(
      make('div', { color: chosen ? INK.muted : INK.warn, fontSize: '12px' },
        chosen ? `${FIELD_LABELS[check.field]}, as chosen:` : `${FIELD_LABELS[check.field]} "${check.cadastre}" is not on the map near the building. Near it:`),
    );
    const chips = make('div', { display: 'flex', flexWrap: 'wrap', gap: '6px' });
    if (check.cadastre) {
      chips.appendChild(
        composeChip(check.cadastre, check.chosen === check.cadastre, () => {
          compose.addressChoice.delete(check.field);
          composeRefresh();
        }, { value: true, title: 'As the cadastre has it' }),
      );
    }
    check.options.slice(0, 4).forEach((value) =>
      chips.appendChild(
        composeChip(value, check.chosen === value, () => {
          compose.addressChoice.set(check.field, value);
          composeRefresh();
        }, { value: true, title: 'As it is on the map near the building' }),
      ),
    );
    box.appendChild(chips);
    section.appendChild(box);
  });
  const spelled = checks.filter((check) => fieldOn(check.field) && check.source === 'osm').map((check) => FIELD_LABELS[check.field].toLowerCase());
  if (spelled.length) section.appendChild(make('div', { color: INK.muted, fontSize: '12px' }, `Written as the map has it: ${spelled.join(', ')}.`));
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
  composeAddressChecks(section, withAddress.addressChecks);
  if (addressOpen) {
    const fields: [string, string, string | number | null | undefined][] = [
      ['street', 'Street', record.street],
      ['number', 'Number', record.number],
      ['suburb', 'Suburb', record.suburb],
      ['city', 'City', `${record.city || CONFIG.city}${record.state || CONFIG.state ? `, ${record.state || CONFIG.state}` : ''}`],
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
  composeFootprints(body, plan);
  composeOptions(body, plan);
  composeExisting(body, plan);
  composeAddress(body, plan);

  const foot = make('div', { flex: 'none', display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 14px 12px', borderTop: `1px solid ${INK.line}`, background: INK.slab });
  // What will happen is one slot that can be filled again, so a preview can show its own result there.
  const outcome = make('div');
  outcome.appendChild(composeOutcome(plan));
  const actions = make('div', { display: 'flex', gap: '8px' });
  const cancel = make('button', { padding: '8px 12px', border: `1px solid ${INK.line}`, borderRadius: '6px', background: 'transparent', color: INK.text, font: '600 13px system-ui, sans-serif', cursor: 'pointer' }, 'Cancel');
  cancel.addEventListener('click', composeClose);
  const ready = Boolean(plan && plan.ok && plan.buildings.length);
  const apply = make('button', {
    flex: '1',
    padding: '8px 12px',
    border: `1px solid ${buildingColor(1)}`,
    borderRadius: '6px',
    background: buildingColor(1),
    color: '#04121f',
    font: '600 13px system-ui, sans-serif',
    cursor: ready ? 'pointer' : 'not-allowed',
    opacity: ready ? '1' : '0.4',
  }, plan && plan.buildings.length ? composeApplyLabel(plan) : 'Nothing to apply');
  apply.disabled = !ready;
  apply.addEventListener('click', () => composeShortcutApply('add'));
  actions.append(cancel, apply);
  const showing = (shown: Plan | null) => {
    outcome.replaceChildren(composeOutcome(shown));
    apply.textContent = shown && shown.buildings.length ? composeApplyLabel(shown) : 'Nothing to apply';
  };
  const presets = composeShortcutRow(plan, showing);
  foot.append(outcome, ...(presets ? [presets] : []), actions);
  panel.appendChild(foot);
  body.scrollTop = scrolled;
  if (!compose.checked) {
    compose.checked = true;
    composeSelfCheck();
  }
}
