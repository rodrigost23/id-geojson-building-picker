import { composeDraw } from './draw.js';
import { composeApply, composeClose } from './execute.js';
import { composePlan, composeTogglePromoted } from './plan.js';
import { compose } from './state.js';
import { CONFIG, VERSION } from '../config.js';
import { houseNumberOf, partUse } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { ringDifference } from '../geometry/rings.js';
import { mapNodeOf } from '../gestures/events.js';
import { PREVIEW_COLORS, SVG_NS } from '../gestures/preview.js';
import { FILL_KEYS } from '../osm/address-tags.js';
import { heightValue } from '../osm/tags.js';
import type { Candidate } from '../types.js';
import type { AddressRecord, ExistingPlan } from './types.js';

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

export function composeCheckbox(label: string, checked: boolean, onChange: (checked: boolean) => void, disabled?: boolean, hint?: string) {
  const row = make('label', { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', padding: '2px 0', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? '0.5' : '1' });
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = Boolean(checked);
  box.disabled = Boolean(disabled);
  box.addEventListener('change', () => onChange(box.checked));
  row.append(box, make('span', null, label));
  if (hint) row.appendChild(make('span', { color: '#ffb340', fontSize: '12px' }, hint));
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
  const heading = (text: string) => panel.appendChild(make('div', { fontWeight: 'bold', margin: '10px 0 3px', color: '#9ec9ff' }, text));
  const titleRow = make('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center' });
  titleRow.append(make('span', { fontWeight: 'bold' }, `Building picker ${VERSION}`), make('span', { color: '#aaa', fontSize: '12px' }, 'Enter applies, Esc cancels'));
  panel.appendChild(titleRow);

  heading('Footprints');
  compose.bases.forEach((entry, index) => {
    const mode = compose.mode.get(entry.item.key);
    const row = make('div', { margin: '4px 0 2px', padding: '3px 4px', borderRadius: '4px', background: 'rgba(255,255,255,0.06)' });
    const swatch = make('span', { display: 'inline-block', width: '10px', height: '10px', borderRadius: '2px', marginRight: '6px', background: PREVIEW_COLORS[index % PREVIEW_COLORS.length] });
    const house = houseNumberOf(entry.item);
    const head = make('div', { display: 'flex', alignItems: 'center', gap: '4px' });
    head.append(swatch, make('span', null, `${composeHeightLabel(entry.item)} · ${entry.item.code} · ${Math.round(entry.item.area)} m²${house ? ` · no. ${house}` : ''}`));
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
    [['in', 'In this building'], ['apart', 'Separate building'], ['ignore', 'Ignore']].forEach(([value, label]) => {
      const button = make('button', {
        padding: '2px 7px',
        border: '1px solid #666',
        borderRadius: '4px',
        background: mode === value ? '#0a84ff' : 'transparent',
        color: '#fff',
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
          if (checked) compose.include.add(part.key);
          else compose.include.delete(part.key);
          composeRefresh();
        },
        mode === 'ignore' || compose.split.has(part.key),
        compose.split.has(part.key) ? 'own building' : optional && !compose.include.has(part.key) ? 'off by default' : '',
      );
      css(line, { marginLeft: '16px' });
      const rest = mode === 'ignore' ? null : ringDifference(entry.item.ring, part.ring);
      const split = compose.split.has(part.key);
      const buttons = make('span', { display: 'inline-flex', gap: '4px', marginLeft: 'auto' });
      buttons.append(
        composeLink(
          'Split off',
          rest || split
            ? 'Map this footprint as a building of its own, and the rest of the base as another building next to it.'
            : 'Only a part against the edge of its base can be split off.',
          (event: Event) => {
            event.preventDefault();
            if (split) compose.split.delete(part.key);
            else compose.split.add(part.key);
            composeRefresh();
          },
          { active: split, disabled: mode === 'ignore' || (!rest && !split) },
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

  heading('Merge and structure');
  panel.appendChild(
    composeCheckbox('One building without parts', compose.flat, (checked) => {
      compose.flat = checked;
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

  if (plan && plan.buildings.length) {
    heading('Result');
    plan.buildings.forEach((building, index) => {
      const box = make('div', { margin: '2px 0 6px' });
      box.appendChild(
        make('div', { color: '#9ae59a' }, `Building ${plan.buildings.length > 1 ? index + 1 : ''}: outline ${building.outline.tags.height ? `${building.outline.tags.height} m` : 'no height'}${building.parts.length || building.ground ? ' (tallest part included)' : ''}`.replace('Building :', 'Building:')),
      );
      const rows = [...(building.ground ? [building.ground] : []), ...building.parts];
      rows.forEach((row) => {
        const label = row.role === 'ground' ? 'ground' : row.role === 'base' ? 'base' : row.item.virtual ? 'merged' : row.item.code;
        const from = row.tags.min_height ? ` from ${row.tags.min_height}` : '';
        box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, `${label}: ${row.tags.height ? `${row.tags.height} m` : 'n/a'}${from} · ${row.tags['building:part']}`));
      });
      if (building.flat) box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, 'no parts'));
      const filled = Object.entries(building.outline.tags).filter(([key]) => FILL_KEYS.includes(key) || key === 'source');
      if (filled.length) box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, filled.map(([key, value]) => `${key.replace('addr:', '')}=${value}`).join(' · ')));
      panel.appendChild(box);
    });
    if (plan.ignored.length) {
      panel.appendChild(make('div', { color: '#aaa', fontSize: '12px' }, `Left out: ${plan.ignored.length} footprint${plan.ignored.length === 1 ? '' : 's'}`));
    }
  }

  const main = plan && plan.buildings.find((building) => building.main && building.existing);
  if (main) {
    heading('Building already here');
    const existing = main.existing as ExistingPlan;
    main.options.forEach((option) => {
      const row = make('label', { display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', opacity: option.enabled ? '1' : '0.5' });
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'building-picker-existing';
      radio.checked = existing.action === option.value;
      radio.disabled = !option.enabled;
      radio.addEventListener('change', () => {
        compose.existingAction = option.value;
        composeRefresh();
      });
      row.append(radio, make('span', null, option.label));
      if (!option.enabled && option.reason) row.appendChild(make('span', { color: '#ffb340', fontSize: '12px' }, option.reason));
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
  if (!withAddress) {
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
    const grid = make('div', { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '10px' });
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
  const apply = make('button', { padding: '5px 12px', border: '0', borderRadius: '4px', background: '#0a84ff', color: '#fff', cursor: 'pointer', opacity: plan && plan.ok ? '1' : '0.4' }, 'Apply');
  apply.disabled = !(plan && plan.ok);
  apply.addEventListener('click', () => composeApply());
  const cancel = make('button', { padding: '5px 12px', border: '0', borderRadius: '4px', background: '#555', color: '#fff', cursor: 'pointer' }, 'Cancel');
  cancel.addEventListener('click', composeClose);
  buttons.append(apply, cancel);
  panel.appendChild(buttons);
  if (!compose.checked) {
    compose.checked = true;
    composeSelfCheck();
  }
}
