import { composeApply, composeClose } from './execute.js';
import { composeHighlightRow, composeRefresh, css } from './panel.js';
import { STATE_COLORS, compose } from './state.js';
import { describe } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { ringContains } from '../geometry/local.js';
import { mapNodeOf, swallow } from '../gestures/events.js';
import { SVG_NS } from '../gestures/preview.js';
import type { Candidate, EditorContext, OsmEntity, Ring } from '../types.js';

export function composeDraw() {
  compose.frame = 0;
  const ctx = getContext();
  if (!ctx || !compose.svg) return;
  if (!compose.open) {
    compose.svg.style.display = 'none';
    return;
  }
  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return;
  const rect = mapNode.getBoundingClientRect();
  css(compose.svg, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, display: 'block' });
  const svg = compose.svg;
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const points = (ring: Ring) => ring.map((p) => ctx.project(p).map((v) => v.toFixed(1)).join(',')).join(' ');
  const polygon = (ring: Ring, color: string, width: number, fill: number, dash?: string) => {
    const node = document.createElementNS(SVG_NS, 'polygon');
    node.setAttribute('points', points(ring));
    node.setAttribute('fill', color);
    node.setAttribute('fill-opacity', String(fill));
    node.setAttribute('stroke', color);
    node.setAttribute('stroke-width', String(width));
    node.setAttribute('stroke-linejoin', 'round');
    if (dash) node.setAttribute('stroke-dasharray', dash);
    svg.appendChild(node);
  };
  const label = (ring: Ring, text: string) => {
    const open = ring.slice(0, -1);
    const centre = [open.reduce((sum: number, p) => sum + p[0], 0) / open.length, open.reduce((sum: number, p) => sum + p[1], 0) / open.length];
    const [x, y] = ctx.project(centre);
    const node = document.createElementNS(SVG_NS, 'text');
    node.setAttribute('x', x.toFixed(1));
    node.setAttribute('y', y.toFixed(1));
    node.setAttribute('text-anchor', 'middle');
    node.setAttribute('font-size', '12');
    node.setAttribute('font-family', 'sans-serif');
    node.setAttribute('fill', '#fff');
    node.setAttribute('stroke', '#000');
    node.setAttribute('stroke-width', '3');
    node.setAttribute('paint-order', 'stroke');
    node.textContent = text;
    svg.appendChild(node);
  };
  const plan = compose.plan;
  const used = new Set();
  if (plan) {
    plan.buildings.forEach((building) => {
      const existing = building.existing;
      if (existing && existing.action !== 'create' && existing.action !== 'parts' && existing.action !== 'tags') {
        polygon(existing.ring, '#ff453a', 3, 0.08, '7 5');
        if (existing.removeParts) existing.olds.forEach((old) => polygon(ctx.graph().childNodes(old).map((n: OsmEntity) => n.loc), '#ff453a', 2, 0.08, '4 4'));
      }
    });
    plan.ignored.forEach((item) => polygon(item.ring, STATE_COLORS.out, 1.5, 0.05, '4 4'));
    plan.buildings.forEach((building) => {
      const existing = building.existing;
      if (existing && existing.action === 'tags') {
        // Only the tags change, so the building already mapped is what the preview shows.
        polygon(existing.ring, '#ffffff', 3, 0.1);
        label(existing.ring, 'address only, shape kept');
        return;
      }
      // One look for each state, on the map and in the panel: the first building is blue, the others green.
      const color = building.main ? STATE_COLORS.in : STATE_COLORS.own;
      const rows = [...(building.ground ? [building.ground] : []), ...building.parts];
      rows.forEach((row) => {
        if (row.item.mergedFrom) row.item.mergedFrom.forEach((member) => used.add(member.key));
        used.add(row.item.key);
        polygon(row.ring, color, 1.5, 0.3);
      });
      polygon(building.outline.ring, color, 3.5, building.parts.length ? 0.05 : 0.2);
      (building.outline.holes || []).forEach((hole) => polygon(hole, '#ff9f0a', 2.5, 0.35, '6 3'));
      rows.forEach((row) => label(row.ring, row.tags.height ? `${row.tags.height} m` : 'n/a'));
      if (!rows.length) label(building.outline.ring, building.outline.tags.height ? `${building.outline.tags.height} m` : 'n/a');
    });
  }
  const focusedItem = compose.items.find((item) => item.key === compose.focus);
  const focusedGroup = compose.groups.find((group) => group.id === compose.focus);
  const focusRing = focusedItem ? focusedItem.ring : focusedGroup ? focusedGroup.ring : null;
  if (focusRing) polygon(focusRing, '#ffffff', 4, 0.15);
  compose.frame = requestAnimationFrame(composeDraw);
}

export function composeOnKey(event: KeyboardEvent) {
  if (!compose.open) return;
  if (event.key === 'Escape') {
    swallow(event);
    composeClose();
  } else if (
    event.key === 'Enter' &&
    compose.plan &&
    compose.plan.ok &&
    !(event.target instanceof Element && event.target.closest('button, input'))
  ) {
    swallow(event);
    composeApply();
  }
}

/** The footprint of the panel under a point of the screen. A part wins over the base it stands on. */
export function composeHitAt(ctx: EditorContext, clientX: number, clientY: number): Candidate | null {
  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return null;
  const rect = mapNode.getBoundingClientRect();
  const loc = ctx.projection.invert([clientX - rect.left, clientY - rect.top]);
  return compose.items.filter((item) => ringContains(item.ring, loc)).sort((a, b) => a.area - b.area)[0] || null;
}

/** What a click on a footprint does: the next state in the order of the icons, in the building, own building, left out. */
export interface ComposeStep {
  text: string;
  blocked: boolean;
  run: () => void;
}

export function composeStepFor(hit: Candidate): ComposeStep {
  const names = { in: 'in the building', own: 'a building of its own', out: 'left out' };
  const base = compose.bases.find((entry) => entry.item.key === hit.key);
  if (base) {
    const order = ['in', 'apart', 'ignore'];
    const next = order[(order.indexOf(compose.mode.get(hit.key) ?? '') + 1) % order.length];
    const label = next === 'in' ? names.in : next === 'apart' ? names.own : names.out;
    return { text: `${describe(hit)}: ${label}.`, blocked: false, run: () => void compose.mode.set(hit.key, next) };
  }
  const owner = compose.bases.find((entry) => entry.parts.some((part) => part.key === hit.key));
  if (!owner || compose.mode.get(owner.item.key) === 'ignore') {
    return { text: 'The base of this footprint is left out.', blocked: true, run: () => {} };
  }
  if (compose.split.has(hit.key)) {
    return {
      text: `${describe(hit)}: ${names.out}.`,
      blocked: false,
      run: () => {
        compose.split.delete(hit.key);
        compose.include.delete(hit.key);
      },
    };
  }
  if (compose.include.has(hit.key)) {
    return {
      text: `${describe(hit)}: ${names.own}.`,
      blocked: false,
      run: () => {
        compose.include.delete(hit.key);
        compose.cut.delete(hit.key);
        compose.split.add(hit.key);
      },
    };
  }
  return {
    text: `${describe(hit)}: ${names.in}.`,
    blocked: false,
    run: () => {
      compose.include.add(hit.key);
      compose.cut.delete(hit.key);
    },
  };
}

/**
 * With the panel open and the modifier held, the footprint under the cursor is outlined on the map and
 * in the panel, the cursor becomes a pointer, and a label says what a click would do.
 */
export function composeHoverAt(ctx: EditorContext, clientX: number, clientY: number) {
  const hit = composeHitAt(ctx, clientX, clientY);
  const key = hit ? hit.key : null;
  if (compose.focus !== key) {
    compose.focus = key;
    composeHighlightRow(key);
  }
  const root = document.documentElement;
  if (!hit) {
    root.classList.remove('building-picker-toggle');
    return false;
  }
  const step = composeStepFor(hit);
  root.classList.toggle('building-picker-toggle', !step.blocked);
  return step;
}

/** Ends the hover on the map. */
export function composeHoverEnd() {
  document.documentElement.classList.remove('building-picker-toggle');
  if (compose.focus !== null) {
    compose.focus = null;
    composeHighlightRow(null);
  }
}

/** With the panel open, the modifier and a click on a footprint changes its state instead of adding a building. */
export function composeToggleAt(ctx: EditorContext, event: MouseEvent) {
  const hit = composeHitAt(ctx, event.clientX, event.clientY);
  if (!hit) {
    toast('No footprint of this panel here.');
    return;
  }
  const step = composeStepFor(hit);
  step.run();
  toast(step.text);
  if (!step.blocked) composeRefresh();
}
