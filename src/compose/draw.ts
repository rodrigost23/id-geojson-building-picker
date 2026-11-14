import { composeCanReshape, composeChildren, composeContribution, composeIsBase, composeLosses, composePartState, composeSetBase, composeSetPart, composeUnsplit } from './choices.js';
import { composeApply, composeClose } from './execute.js';
import { composeApplyLabel, composeHeightLabel, composeHighlightRow, composeRefresh, css } from './panel.js';
import { BUILDING_COLORS, buildingColor, buildingName, compose } from './state.js';
import { describe } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { toast } from '../editor/toast.js';
import { ringContains } from '../geometry/local.js';
import { mapNodeOf, overMap, swallow } from '../gestures/events.js';
import { SVG_NS } from '../gestures/preview.js';
import type { Candidate, EditorContext, OsmEntity, Ring } from '../types.js';

/** The color of a hole that bases close in, on the map and in the footer. */
const HOLE_COLOR = '#ff9f0a';

export function composeDraw() {
  compose.frame = 0;
  const ctx = getContext();
  if (!ctx || !compose.svg) return;
  if (!compose.open) {
    compose.svg.style.display = 'none';
    compose.apply = null;
    compose.applyHover = false;
    return;
  }
  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return;
  const rect = mapNode.getBoundingClientRect();
  css(compose.svg, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, display: 'block' });
  const svg = compose.svg;
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const screen = (ring: Ring) => ring.map((p) => ctx.project(p));
  const points = (ring: Ring) => screen(ring).map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
  const polygon = (ring: Ring, color: string, width: number, fill: number, dash?: string, strokeOpacity = 1) => {
    const node = document.createElementNS(SVG_NS, 'polygon');
    node.setAttribute('points', points(ring));
    node.setAttribute('fill', color);
    node.setAttribute('fill-opacity', String(fill));
    node.setAttribute('stroke', color);
    node.setAttribute('stroke-opacity', String(strokeOpacity));
    node.setAttribute('stroke-width', String(width));
    node.setAttribute('stroke-linejoin', 'round');
    if (dash) node.setAttribute('stroke-dasharray', dash);
    svg.appendChild(node);
  };
  /** An outline with its holes cut out of the fill. */
  const area = (ring: Ring, holes: Ring[], color: string, width: number, fill: number) => {
    const path = document.createElementNS(SVG_NS, 'path');
    const d = [ring, ...holes].map((r) => `M${screen(r).map((p) => p.map((v) => v.toFixed(1)).join(',')).join('L')}Z`).join('');
    path.setAttribute('d', d);
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('fill', color);
    path.setAttribute('fill-opacity', String(fill));
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', String(width));
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
  };
  const text = (x: number, y: number, content: string, anchor = 'middle') => {
    const node = document.createElementNS(SVG_NS, 'text');
    node.setAttribute('x', x.toFixed(1));
    node.setAttribute('y', y.toFixed(1));
    node.setAttribute('text-anchor', anchor);
    node.setAttribute('font-size', '12');
    node.setAttribute('font-weight', '600');
    node.setAttribute('font-family', 'system-ui, sans-serif');
    node.setAttribute('fill', '#fff');
    node.setAttribute('stroke', '#0b0e12');
    node.setAttribute('stroke-width', '3');
    node.setAttribute('paint-order', 'stroke');
    node.textContent = content;
    svg.appendChild(node);
  };
  const centre = (ring: Ring) => {
    const open = ring.slice(0, -1);
    return ctx.project([open.reduce((sum: number, p) => sum + p[0], 0) / open.length, open.reduce((sum: number, p) => sum + p[1], 0) / open.length]);
  };
  /** The height of a footprint at its middle. A base with parts on it has it at the bottom, so it does not sit on theirs. */
  const label = (ring: Ring, content: string, bottom = false) => {
    const [x, y] = centre(ring);
    if (!bottom) return text(x, y + 4, content);
    const low = Math.max(...screen(ring).map((p) => p[1]));
    text(x, low - 8, content);
  };
  /** A small label in the color of the building, at its top left corner, so the colors need no legend. */
  const cornerOf = (ring: Ring) => screen(ring.slice(0, -1)).sort((a, b) => a[1] - b[1] || a[0] - b[0])[0];
  const pillWidth = (number: number) => buildingName(number, true).length * 6.6 + 12;
  const pill = (ring: Ring, number: number) => {
    const corner = cornerOf(ring);
    const name = buildingName(number, true);
    const width = pillWidth(number);
    const x = corner[0] + 4;
    const y = corner[1] + 4;
    const box = document.createElementNS(SVG_NS, 'rect');
    box.setAttribute('x', x.toFixed(1));
    box.setAttribute('y', y.toFixed(1));
    box.setAttribute('width', width.toFixed(1));
    box.setAttribute('height', '16');
    box.setAttribute('rx', '8');
    box.setAttribute('fill', buildingColor(number));
    svg.appendChild(box);
    const words = document.createElementNS(SVG_NS, 'text');
    words.setAttribute('x', (x + width / 2).toFixed(1));
    words.setAttribute('y', (y + 12).toFixed(1));
    words.setAttribute('text-anchor', 'middle');
    words.setAttribute('font-size', '11');
    words.setAttribute('font-weight', '700');
    words.setAttribute('font-family', 'system-ui, sans-serif');
    words.setAttribute('fill', '#04121f');
    words.textContent = name;
    svg.appendChild(words);
  };
  const plan = compose.plan;
  if (plan) {
    plan.buildings.forEach((building) => {
      const existing = building.existing;
      if (existing && existing.action !== 'create' && existing.action !== 'parts' && existing.action !== 'tags') {
        polygon(existing.ring, '#ff453a', 3, 0.08, '7 5');
        if (existing.removeParts) existing.olds.forEach((old) => polygon(ctx.graph().childNodes(old).map((n: OsmEntity) => n.loc), '#ff453a', 2, 0.08, '4 4'));
      }
    });
    // What is not mapped is dashed grey. What was cut out of an outline is dashed red.
    plan.ignored.forEach((item) => polygon(item.ring, BUILDING_COLORS['0'], 2, 0.08, '7 5'));
    plan.cut.forEach((item) => polygon(item.ring, BUILDING_COLORS.cut, 2, 0.1, '7 5'));
    // Every footprint shows its height, mapped or not.
    [...plan.ignored, ...plan.cut].forEach((item) => {
      const height = composeHeightLabel(item);
      if (height !== 'n/a') label(item.ring, height, composeChildren(item.key).length > 0);
    });
    plan.buildings.forEach((building) => {
      const existing = building.existing;
      if (existing && existing.action === 'tags') {
        // Only the tags change, so the building already mapped is what the preview shows.
        polygon(existing.ring, '#ffffff', 3, 0.1);
        label(existing.ring, 'address only, shape kept');
        return;
      }
      // One color for each building: the fill, the outline, and the thin line of each part in it.
      const color = buildingColor(building.number);
      const rows = [...(building.ground ? [building.ground] : []), ...building.parts];
      area(building.outline.ring, building.outline.holes || [], color, 3.5, 0.3);
      rows.forEach((row) => {
        if (row.role !== 'ground') polygon(row.ring, color, 1.5, 0, undefined, 0.7);
      });
      // A hole that bases close in is cut out of the fill, and its edge is dashed orange.
      (building.outline.holes || []).forEach((hole) => polygon(hole, HOLE_COLOR, 2.5, 0, '6 3'));
      pill(building.outline.ring, building.number);
      // A footprint with others standing on it has its height at the bottom, so it does not sit on theirs.
      // Bases merged into one body show the height of each base where it is, and not one for the merged body.
      const merged = Boolean(building.ground && building.ground.item.virtual);
      rows.forEach((row) => {
        if (merged && row.role === 'ground') {
          building.bases.forEach((base) => label(base.ring, composeHeightLabel(base), composeChildren(base.key).length > 0));
          return;
        }
        label(row.ring, row.tags.height ? `${row.tags.height} m` : 'n/a', composeChildren(row.item.key).length > 0 || (row.role === 'ground' && building.parts.length > 0));
      });
      if (!rows.length) label(building.outline.ring, building.outline.tags.height ? `${building.outline.tags.height} m` : 'n/a');
    });
  }
  // The highlight is what the footprint contributes now: its own shape, less what was taken from it.
  const focusedItem = compose.items.find((item) => item.key === compose.focus);
  const focusedGroup = compose.groups.find((group) => group.id === compose.focus);
  const focusRing = focusedItem ? composeContribution(focusedItem, composeLosses()) : focusedGroup ? focusedGroup.ring : null;
  if (focusRing) polygon(focusRing, '#ffffff', 3.5, 0.06);

  // The round apply button sits next to the label of the main building, so it is where the eye already is.
  compose.apply = null;
  const main = plan && (plan.buildings.find((building) => building.number === 1) || plan.buildings[0]);
  if (plan && main) {
    const radius = 12;
    const corner = cornerOf(main.outline.ring);
    const tagsOnly = main.existing && main.existing.action === 'tags';
    const wanted = corner[0] + 4 + (tagsOnly ? 0 : pillWidth(main.number) + 6) + radius;
    const x = Math.min(Math.max(wanted, radius + 4), rect.width - radius - 4);
    const y = Math.min(Math.max(corner[1] + 12, radius + 4), rect.height - radius - 4);
    compose.apply = { x: rect.left + x, y: rect.top + y, radius };
    const hover = compose.applyHover;
    const disc = document.createElementNS(SVG_NS, 'circle');
    disc.setAttribute('cx', x.toFixed(1));
    disc.setAttribute('cy', y.toFixed(1));
    disc.setAttribute('r', String(hover ? radius + 2 : radius));
    disc.setAttribute('fill', plan.ok ? '#30d158' : BUILDING_COLORS['0']);
    disc.setAttribute('fill-opacity', plan.ok ? '1' : '0.75');
    disc.setAttribute('stroke', '#0b0e12');
    disc.setAttribute('stroke-width', '2');
    svg.appendChild(disc);
    const tick = document.createElementNS(SVG_NS, 'path');
    tick.setAttribute('d', `M${(x - 5).toFixed(1)} ${(y + 0.5).toFixed(1)}L${(x - 1.5).toFixed(1)} ${(y + 4).toFixed(1)}L${(x + 5).toFixed(1)} ${(y - 3.5).toFixed(1)}`);
    tick.setAttribute('fill', 'none');
    tick.setAttribute('stroke', '#04121f');
    tick.setAttribute('stroke-width', '2.6');
    tick.setAttribute('stroke-linecap', 'round');
    tick.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(tick);
    if (hover) text(x + radius + 8, y + 4, plan.ok ? composeApplyLabel(plan) : plan.notes[0] || 'Nothing to apply', 'start');
  }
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

/** The footprint of the panel under a point of the screen. A part wins over what it stands on. */
export function composeHitAt(ctx: EditorContext, clientX: number, clientY: number): Candidate | null {
  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return null;
  const rect = mapNode.getBoundingClientRect();
  const loc = ctx.projection.invert([clientX - rect.left, clientY - rect.top]);
  return compose.items.filter((item) => ringContains(item.ring, loc)).sort((a, b) => a.area - b.area)[0] || null;
}

/** What a click on a footprint does, and what to tell about it. */
export interface ComposeStep {
  text: string;
  blocked: boolean;
  run: () => void;
}

/**
 * The next state of a footprint when it is clicked on the map or on its card. A base, or a part that is a building,
 * goes in or out. A part goes in, then out, then cut out when it can be, and back in. A part that was split off
 * becomes a part again, left out: splitting itself is a button of the panel.
 */
export function composeStepFor(hit: Candidate): ComposeStep {
  if (composeIsBase(hit.key)) {
    const on = compose.mode.get(hit.key) === 'in';
    return { text: `${describe(hit)}: ${on ? 'left out' : 'in the building'}.`, blocked: false, run: () => composeSetBase(hit.key, !on) };
  }
  const state = composePartState(hit.key);
  if (state === 'split') {
    return { text: `${describe(hit)}: back to a part, left out.`, blocked: false, run: () => composeUnsplit(hit.key, 'out') };
  }
  const next = state === 'in' ? 'out' : state === 'out' ? (composeCanReshape(hit) ? 'cut' : 'in') : 'in';
  const words = { in: 'in the building', out: 'left out', cut: 'left out and cut out of the outline' };
  return { text: `${describe(hit)}: ${words[next]}.`, blocked: false, run: () => composeSetPart(hit.key, next) };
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

/** Whether a point of the screen is on the round apply button of the map. */
export function composeApplyHit(clientX: number, clientY: number) {
  const spot = compose.apply;
  return Boolean(compose.open && spot && Math.hypot(clientX - spot.x, clientY - spot.y) <= spot.radius + 3);
}

/**
 * The round apply button on the map. Every pointer event that starts on it is stopped here, before the editor sees
 * it, so pressing it never selects or deselects what lies under it. A click on it applies the plan.
 */
export function composeOnPointer(event: MouseEvent) {
  if (!compose.open) return;
  const ctx = getContext();
  if (!ctx) return;
  const onPanel = event.target instanceof Node && Boolean(compose.panel && compose.panel.contains(event.target));
  const over = !onPanel && overMap(ctx, event.target) && composeApplyHit(event.clientX, event.clientY);
  if (event.type === 'pointermove') {
    if (over !== compose.applyHover) {
      compose.applyHover = over;
      document.documentElement.classList.toggle('building-picker-toggle', over);
    }
    return;
  }
  if (!over || event.button !== 0) return;
  event.stopImmediatePropagation();
  event.preventDefault();
  if (event.type !== 'click') return;
  const plan = compose.plan;
  if (plan && plan.ok) composeApply(ctx);
  else toast((plan && plan.notes[0]) || 'Nothing to apply yet.');
}
