import { STATE_COLORS, composeDraw } from './draw.js';
import { composeClose } from './execute.js';
import { composePlan, composeTogglePromoted } from './plan.js';
import { composePlanFor, composeShortcutApply, composeSummary, shortcutState } from './shortcuts.js';
import type { ShortcutKind } from './shortcuts.js';
import { compose } from './state.js';
import { CONFIG, VERSION } from '../config.js';
import { houseNumberOf, partUse } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { ringDifference } from '../geometry/rings.js';
import { mapNodeOf } from '../gestures/events.js';
import { SVG_NS } from '../gestures/preview.js';
import { FILL_KEYS } from '../osm/address-tags.js';
import { heightValue } from '../osm/tags.js';
import type { Candidate, Ring } from '../types.js';
import type { AddressRecord, ExistingPlan, Plan } from './types.js';

// Panel. Every style goes through element.style, which a page policy on inline style
// elements does not block.

export const PANEL_STYLE = {
  position: 'fixed',
  zIndex: '99996',
  boxSizing: 'border-box',
  overflowY: 'auto',
  padding: '10px',
  borderRadius: '8px',
  background: 'rgba(24,24,24,0.96)',
  color: '#fff',
  font: '13px/1.4 sans-serif',
  display: 'none',
  boxShadow: '0 4px 18px rgba(0,0,0,0.45)',
};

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
      padding: '1px 7px',
      border: '1px solid #666',
      borderRadius: '10px',
      background: option === value ? '#0a84ff' : 'transparent',
      color: '#fff',
      cursor: disabled ? 'default' : 'pointer',
      opacity: disabled ? '0.45' : '1',
      font: '12px sans-serif',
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
  if (hint) text.appendChild(make('span', { display: 'block', color: '#ffb340', fontSize: '12px' }, hint));
  row.append(box, text);
  return row;
}

export function composeLink(label: string, title: string, onClick: (event: Event) => void, state: { active?: boolean; disabled?: boolean } = {}) {
  const button = make('button', {
    padding: '0 6px',
    border: '1px solid #666',
    borderRadius: '10px',
    background: state.active ? '#0a84ff' : 'transparent',
    color: state.active ? '#fff' : '#9ec9ff',
    cursor: state.disabled ? 'default' : 'pointer',
    opacity: state.disabled ? '0.45' : '1',
    font: '11px sans-serif',
    whiteSpace: 'nowrap',
  }, label);
  button.title = title;
  button.disabled = Boolean(state.disabled);
  button.addEventListener('click', onClick);
  return button;
}

export type FootprintState = 'in' | 'own' | 'out';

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

/**
 * The apply buttons under the title. Each one finishes the job in one click: the current
 * choices, or the current choices with one change. Hovering a button previews it on the map
 * without touching the panel state.
 */
function composeShortcuts(panel: HTMLElement, plan: Plan | null) {
  const ctx = getContext();
  if (!ctx) return;
  const idle = 'The buttons use the choices below.';
  const hint = make('div', { color: '#aaa', fontSize: '12px', minHeight: '16px', marginTop: '4px' }, idle);
  const preview = (kind: ShortcutKind | null) => {
    compose.plan = kind ? composePlanFor(ctx, kind) : composePlan(ctx);
    hint.textContent = kind ? `Preview: ${composeSummary(compose.plan)}` : idle;
  };
  const count = plan ? plan.buildings.length : 0;
  const addOnly = Boolean(plan && plan.buildings.length && plan.buildings.every((building) => building.existing && building.existing.action === 'tags'));
  const defs: [ShortcutKind, string][] = [
    ['add', addOnly ? 'Add address, keep shape' : count ? `Apply ${count} building${count === 1 ? '' : 's'}` : 'Nothing to apply'],
    ['flat', 'As one building'],
    ['geometry', 'Geometry only'],
    ['address', 'Address only, keep shape'],
    ['update', 'Update existing'],
  ];
  const grid = make('div', { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px', marginTop: '6px' });
  defs.forEach(([kind, label]) => {
    const state = shortcutState(ctx, kind, plan);
    if (!state.shown) return;
    const primary = kind === 'add';
    const button = make('button', {
      padding: '5px 8px',
      border: primary ? '0' : '1px solid #666',
      borderRadius: '4px',
      background: primary ? STATE_COLORS.in : 'transparent',
      color: primary ? '#04121f' : '#fff',
      fontWeight: primary ? 'bold' : 'normal',
      cursor: state.enabled ? 'pointer' : 'default',
      opacity: state.enabled ? '1' : '0.4',
      font: primary ? 'bold 13px sans-serif' : '12px sans-serif',
      gridColumn: primary ? '1 / -1' : 'auto',
    }, label);
    button.disabled = !state.enabled;
    if (!state.enabled && state.reason) button.title = state.reason;
    button.addEventListener('click', () => composeShortcutApply(kind));
    ['mouseenter', 'focus'].forEach((name) => button.addEventListener(name, () => preview(kind)));
    ['mouseleave', 'blur'].forEach((name) => button.addEventListener(name, () => preview(null)));
    grid.appendChild(button);
  });
  panel.append(grid, hint);
}

export function composeRender() {
  const panel = compose.panel;
  if (!panel) return;
  if (!compose.open) {
    panel.style.display = 'none';
    return;
  }
  composePlace();
  panel.style.display = 'block';
  panel.textContent = '';
  const plan = compose.plan;
  // Each section is told apart by a thin line above its heading.
  const heading = (text: string) => panel.appendChild(make('div', { fontWeight: 'bold', margin: '12px 0 4px', padding: '10px 0 0', borderTop: '1px solid #3a3a3a', color: '#e8ecf1' }, text));
  const titleRow = make('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center' });
  titleRow.append(make('span', { fontWeight: 'bold' }, `Building picker ${VERSION}`), make('span', { color: '#aaa', fontSize: '12px' }, 'Enter applies, Esc cancels'));
  panel.appendChild(titleRow);

  composeShortcuts(panel, plan);

  if (plan && plan.buildings.length) {
    heading('Result');
    plan.buildings.forEach((building, index) => {
      const color = building.main ? STATE_COLORS.in : STATE_COLORS.own;
      const card = make('div', { display: 'flex', gap: '8px', alignItems: 'flex-start', margin: '4px 0 8px' });
      const box = make('div', { flex: '1', minWidth: '0' });
      const shape = building.existing && building.existing.action === 'tags' ? building.existing.ring : building.outline.ring;
      card.append(composeThumb(shape, building.existing && building.existing.action === 'tags' ? [] : building.outline.holes || [], building.main ? 'in' : 'own', 52, 40), box);
      if (building.existing && building.existing.action === 'tags') {
        box.appendChild(make('div', { color: '#ddd' }, 'Building already mapped here: its shape stays, address, name and levels are added.'));
      } else {
        const title = `${plan.buildings.length > 1 ? `Building ${index + 1}` : 'Building'}: outline ${building.outline.tags.height ? `${building.outline.tags.height} m` : 'no height'}${building.parts.length || building.ground ? ' (tallest part included)' : ''}`;
        box.appendChild(make('div', { color }, title));
      }
      const rows = building.existing && building.existing.action === 'tags' ? [] : [...(building.ground ? [building.ground] : []), ...building.parts];
      rows.forEach((row) => {
        const label = row.role === 'ground' ? 'ground' : row.role === 'base' ? 'base' : row.item.virtual ? 'merged' : row.item.code;
        const from = row.tags.min_height ? ` from ${row.tags.min_height}` : '';
        box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, `${label}: ${row.tags.height ? `${row.tags.height} m` : 'n/a'}${from} · ${row.tags['building:part']}`));
      });
      if (building.flat) box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, 'no parts'));
      const filled = Object.entries(building.outline.tags).filter(([key]) => FILL_KEYS.includes(key) || key === 'source');
      if (filled.length) box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, filled.map(([key, value]) => `${key.replace('addr:', '')}=${value}`).join(' · ')));
      panel.appendChild(card);
    });
    if (plan.ignored.length) {
      panel.appendChild(make('div', { color: STATE_COLORS.out, fontSize: '12px' }, `Left out: ${plan.ignored.length} footprint${plan.ignored.length === 1 ? '' : 's'}`));
    }
  }

  heading('Footprints');
  compose.bases.forEach((entry) => {
    const mode = compose.mode.get(entry.item.key);
    const row = make('div', { margin: '4px 0 2px', padding: '3px 4px', borderRadius: '4px', background: 'rgba(255,255,255,0.06)' });
    // The drawing is the footprint itself in the look of its state, the same look the map overlay uses.
    const state: FootprintState = mode === 'in' ? 'in' : mode === 'apart' ? 'own' : 'out';
    const house = houseNumberOf(entry.item);
    const head = make('div', { display: 'flex', alignItems: 'center', gap: '8px' });
    head.append(composeThumb(entry.item.ring, [], state), make('span', null, `${composeHeightLabel(entry.item)} · ${entry.item.code} · ${Math.round(entry.item.area)} m²${house ? ` · no. ${house}` : ''}`));
    if (entry.promoted) {
      head.appendChild(
        composeLink('Use as part again', 'This footprint is mapped as a building of its own. Click to make it a part again.', () => {
          composeTogglePromoted(entry.item.key);
          composeRefresh();
        }),
      );
    }
    row.appendChild(head);
    const modes = make('div', { display: 'flex', gap: '4px', marginTop: '3px' });
    [['in', 'In this building', STATE_COLORS.in], ['apart', 'Own building', STATE_COLORS.own], ['ignore', 'Leave out', STATE_COLORS.out]].forEach(([value, label, color]) => {
      const button = make('button', {
        padding: '2px 7px',
        border: `1px solid ${mode === value ? color : '#666'}`,
        borderRadius: '4px',
        background: mode === value ? color : 'transparent',
        color: mode === value ? '#04121f' : '#fff',
        cursor: 'pointer',
        font: '12px sans-serif',
      }, label);
      button.addEventListener('click', () => {
        compose.mode.set(entry.item.key, value);
        composeRefresh();
      });
      modes.appendChild(button);
    });
    row.appendChild(modes);
    row.appendChild(
      make('div', { color: '#aaa', fontSize: '12px', marginTop: '2px' },
        mode === 'in' ? 'Mapped as the outline of the building.' : mode === 'apart' ? 'Mapped as a separate building of its own.' : 'Not mapped.'),
    );
    row.addEventListener('mouseenter', () => {
      compose.focus = entry.item.key;
    });
    row.addEventListener('mouseleave', () => {
      compose.focus = null;
    });
    panel.appendChild(row);
    entry.parts.forEach((part) => {
      const kind = CONFIG.partKinds[part.code] || 'part';
      const optional = partUse(part.code) === 'optional';
      const line = composeCheckbox(
        `${composeHeightLabel(part)} · ${part.code} · ${Math.round(part.area)} m² · ${kind}`,
        compose.include.has(part.key) || compose.split.has(part.key),
        (checked) => {
          if (checked) {
            compose.include.add(part.key);
            compose.cut.delete(part.key);
          } else compose.include.delete(part.key);
          composeRefresh();
        },
        mode === 'ignore' || compose.split.has(part.key),
        compose.split.has(part.key)
          ? 'own building, cut from the base'
          : compose.cut.has(part.key) && !compose.include.has(part.key)
            ? 'left out and cut from the outline'
            : optional && !compose.include.has(part.key)
              ? 'off by default'
              : '',
      );
      css(line, { marginLeft: '16px' });
      const partState: FootprintState = compose.split.has(part.key) ? 'own' : compose.include.has(part.key) && mode !== 'ignore' ? 'in' : 'out';
      line.insertBefore(composeThumb(part.ring, [], partState, 36, 28), line.firstChild);
      const rest = mode === 'ignore' ? null : ringDifference(entry.item.ring, part.ring);
      const split = compose.split.has(part.key);
      const buttons = make('span', { display: 'inline-flex', gap: '4px', marginLeft: 'auto' });
      const left = !compose.include.has(part.key) && !split;
      const cut = compose.cut.has(part.key) && left;
      buttons.append(
        composeLink(
          'Own building',
          rest || split
            ? 'Cut this footprint from its base and map it as a building of its own. The base keeps the rest of its shape as another building.'
            : 'Only a part against the edge of its base can be made a building of its own.',
          (event: Event) => {
            event.preventDefault();
            if (split) compose.split.delete(part.key);
            else {
              compose.split.add(part.key);
              compose.cut.delete(part.key);
            }
            composeRefresh();
          },
          { active: split, disabled: mode === 'ignore' || (!rest && !split) },
        ),
        composeLink(
          'Cut out',
          rest || cut
            ? 'Leave this footprint out of the map and also cut it from the outline of its base, so the base keeps only the rest.'
            : left
              ? 'Only a part against the edge of its base can be cut from its outline.'
              : 'Leave the footprint out first to cut it from the outline.',
          (event: Event) => {
            event.preventDefault();
            if (cut) compose.cut.delete(part.key);
            else compose.cut.add(part.key);
            composeRefresh();
          },
          { active: cut, disabled: mode === 'ignore' || !left || (!rest && !cut) },
        ),
        composeLink(
          'Use as building',
          'Map this footprint as the building, for when the footprint it stands on is only the lot or yard.',
          (event: Event) => {
            event.preventDefault();
            compose.split.delete(part.key);
            composeTogglePromoted(part.key);
            composeRefresh();
          },
          { disabled: mode === 'ignore' },
        ),
      );
      line.appendChild(buttons);
      line.addEventListener('mouseenter', () => {
        compose.focus = part.key;
      });
      line.addEventListener('mouseleave', () => {
        compose.focus = null;
      });
      panel.appendChild(line);
    });
  });

  heading('Options');
  panel.appendChild(
    composeCheckbox('One building without parts', compose.flat, (checked) => {
      compose.flat = checked;
      composeRefresh();
    }),
  );
  panel.appendChild(
    composeCheckbox('Address, name and levels', compose.tags, (checked) => {
      compose.tags = checked;
      composeRefresh();
    }),
  );
  if (plan && plan.unionInfo && plan.unionInfo.holes && plan.unionInfo.holes.length) {
    panel.appendChild(
      make('div', { color: '#ffb340', fontSize: '12px', padding: '2px 0' },
        `The bases enclose a hole (${plan.unionInfo.holes.map((area) => `${area} m²`).join(', ')}). The outline becomes a multipolygon.`),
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
    panel.appendChild(row);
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
    panel.appendChild(row);
  });

  const main = plan && plan.buildings.find((building) => building.main && building.existing);
  if (main) {
    heading('Building already here');
    const existing = main.existing as ExistingPlan;
    main.options.forEach((option) => {
      const row = make('label', { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '3px 0', opacity: option.enabled ? '1' : '0.5' });
      const radio = document.createElement('input');
      radio.type = 'radio';
      css(radio, controlStyle());
      radio.name = 'building-picker-existing';
      radio.checked = existing.action === option.value;
      radio.disabled = !option.enabled;
      radio.addEventListener('change', () => {
        compose.existingAction = option.value;
        composeRefresh();
      });
      const text = make('span', { flex: '1', minWidth: '0' });
      text.appendChild(make('span', null, option.label));
      if (!option.enabled && option.reason) text.appendChild(make('span', { display: 'block', color: '#ffb340', fontSize: '12px' }, option.reason));
      row.append(radio, text);
      panel.appendChild(row);
    });
    if (existing.action === 'update' && existing.olds.length) {
      panel.appendChild(
        css(
          composeCheckbox(`Remove its ${existing.olds.length} old part${existing.olds.length === 1 ? '' : 's'}`, existing.removeParts, (checked) => {
            compose.removeParts = checked;
            composeRefresh();
          }, compose.flat, compose.flat ? 'always, without parts' : ''),
          { marginLeft: '16px' },
        ),
      );
    }
  }

  const withAddress = plan && plan.buildings.find((building) => building.address);
  heading('Address and name');
  if (!compose.tags) {
    panel.appendChild(make('div', { color: '#aaa', fontSize: '12px' }, 'Off: only the shape, building and source tags are written.'));
  } else if (!withAddress) {
    panel.appendChild(make('div', { color: '#aaa', fontSize: '12px' }, 'The cadastre has no address for these footprints.'));
  } else {
    const record = withAddress.address as AddressRecord;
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
    labels.forEach(([key, label, value]) => {
      if (!value) return;
      grid.appendChild(
        composeCheckbox(`${label}: ${value}`, Boolean(compose.fields[key]), (checked) => {
          compose.fields[key] = checked;
          composeRefresh();
        }),
      );
    });
    panel.appendChild(grid);
    const taken = withAddress.existing && withAddress.existing.way ? (withAddress.existing.relation || withAddress.existing.way).tags : null;
    if (taken) {
      const clash = Object.entries(withAddress.outline.tags).filter(([key, value]) => FILL_KEYS.includes(key) && taken[key] && taken[key] !== value).map(([key]) => key);
      if (clash.length) panel.appendChild(make('div', { color: '#ffb340', fontSize: '12px' }, `The building here already has a different ${clash.join(', ')}. It is kept.`));
    }
  }

  if (plan) plan.notes.forEach((note) => panel.appendChild(make('div', { color: '#ffb340', margin: '6px 0' }, note)));
  const buttons = make('div', { display: 'flex', gap: '6px', marginTop: '10px' });
  const cancel = make('button', { padding: '5px 12px', border: '0', borderRadius: '4px', background: '#555', color: '#fff', cursor: 'pointer' }, 'Cancel');
  cancel.addEventListener('click', composeClose);
  buttons.append(cancel);
  panel.appendChild(buttons);
  if (!compose.checked) {
    compose.checked = true;
    composeSelfCheck();
  }
}
