import { composeApply, composeClose } from './execute.js';
import { composeRefresh, css } from './panel.js';
import { compose } from './state.js';
import { describe } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { ringContains } from '../geometry/local.js';
import { mapNodeOf, swallow } from '../gestures/events.js';
import { SVG_NS } from '../gestures/preview.js';
import type { EditorContext, OsmEntity, Ring } from '../types.js';

/** The look of each state of a footprint, shared by the map overlay and the panel. */
export const STATE_COLORS = { in: '#4da3ff', own: '#2fd3a0', out: '#8e98a6' };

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

/** With the panel open, the modifier and a click on a footprint changes its state instead of adding a building. */
export function composeToggleAt(ctx: EditorContext, event: MouseEvent) {
  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return;
  const rect = mapNode.getBoundingClientRect();
  const loc = ctx.projection.invert([event.clientX - rect.left, event.clientY - rect.top]);
  const hit = compose.items.filter((item) => ringContains(item.ring, loc)).sort((a, b) => a.area - b.area)[0];
  if (!hit) {
    toast('No footprint of this panel here.');
    return;
  }
  const base = compose.bases.find((entry) => entry.item.key === hit.key);
  if (base) {
    const order = ['in', 'apart', 'ignore'];
    const labels: Record<string, string> = { in: 'in this building', apart: 'a separate building', ignore: 'left out' };
    const next = order[(order.indexOf(compose.mode.get(hit.key) ?? '') + 1) % order.length];
    compose.mode.set(hit.key, next);
    toast(`${describe(hit)}: ${labels[next]}.`);
  } else {
    const owner = compose.bases.find((entry) => entry.parts.some((part) => part.key === hit.key));
    if (!owner || compose.mode.get(owner.item.key) === 'ignore') {
      toast('The base of this footprint is left out.');
      return;
    }
    if (compose.split.has(hit.key)) {
      compose.split.delete(hit.key);
      toast(`${describe(hit)}: back to a part.`);
    } else if (compose.include.has(hit.key)) {
      compose.include.delete(hit.key);
      toast(`${describe(hit)}: left out.`);
    } else {
      compose.include.add(hit.key);
      compose.cut.delete(hit.key);
      toast(`${describe(hit)}: included.`);
    }
  }
  composeRefresh();
}
