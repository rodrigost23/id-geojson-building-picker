import { composeHoverAt, composeHoverEnd } from '../compose/draw.js';
import { compose } from '../compose/state.js';
import { CONFIG } from '../config.js';
import { addressFor, fetchAddresses } from '../data/addresses.js';
import { fetchCandidatesWide } from '../data/arcgis.js';
import { choosePrimary, describe, overlappingParts, rankCandidates } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { gate } from '../editor/state.js';
import { distanceMeters } from '../geometry/local.js';
import { mapNodeOf, metersPerPixel, overMap } from './events.js';
import { classify, pendingParts } from '../osm/existing.js';
import type { Candidate, EditorContext, Point, Ring } from '../types.js';

/** The footprint under the cursor, the footprints stacked on it, and what the preview says about them. */
export interface PreviewTarget {
  loc: Point;
  primary: Candidate;
  candidates: Candidate[];
  parts: Candidate[];
  text?: string;
  /** An outline drawn as the one an action replaces. */
  replaced?: Ring | null;
  /** An outline drawn as the one an action keeps. */
  keep?: Ring | null;
}

interface HoverState {
  x: number;
  y: number;
  inMap: boolean;
  cache: { loc: Point; list: Candidate[] } | null;
  target: PreviewTarget | null;
  timer: number;
  sequence: number;
  frame: number;
  svg: SVGSVGElement | null;
  label: HTMLDivElement | null;
}

// Hover preview. While the modifier is held, the footprint under the cursor
// and its overlapping tiers are drawn over the map, before anything is clicked.

export const PREVIEW_COLORS = ['#ff9f0a', '#bf5af2', '#ff375f', '#30d158', '#64d2ff'];

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const hover: HoverState = {
  x: 0,
  y: 0,
  inMap: false,
  cache: null,
  target: null,
  timer: 0,
  sequence: 0,
  frame: 0,
  svg: null,
  label: null,
};

/**
 * The copy cursor while the modifier is held. A constructed stylesheet is not an inline
 * style element, so a page policy that drops those does not drop this one.
 */
export function addCursorRule() {
  const rule =
    'html.building-picker-armed, html.building-picker-armed * { cursor: copy !important; }' +
    'html.building-picker-toggle, html.building-picker-toggle * { cursor: pointer !important; }';
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rule);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return;
  } catch (error) {
    console.warn('[building-picker] constructed stylesheet unavailable', error);
  }
  const style = document.createElement('style');
  style.textContent = rule;
  document.head.appendChild(style);
}

export function ensurePreviewElements() {
  if (hover.svg) return;
  addCursorRule();
  hover.svg = document.createElementNS(SVG_NS, 'svg');
  hover.svg.id = 'building-picker-preview';
  hover.svg.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;z-index:99990;pointer-events:none;display:none;';
  document.body.appendChild(hover.svg);
  hover.label = document.createElement('div');
  hover.label.id = 'building-picker-label';
  hover.label.style.cssText =
    'position:fixed;z-index:99991;pointer-events:none;display:none;padding:4px 8px;' +
    'border-radius:4px;background:rgba(20,20,20,0.88);color:#fff;font:12px/1.35 sans-serif;white-space:pre;';
  document.body.appendChild(hover.label);
}

export function hidePreview() {
  clearTimeout(hover.timer);
  hover.sequence += 1;
  hover.target = null;
  cancelAnimationFrame(hover.frame);
  hover.frame = 0;
  if (!hover.svg || !hover.label) return;
  hover.svg.style.display = 'none';
  hover.label.style.display = 'none';
  document.documentElement.classList.remove('building-picker-armed');
}

export function previewAction(ctx: EditorContext, target: PreviewTarget) {
  const { primary, candidates, loc } = target;
  const plan = classify(ctx, loc, primary, false);
  if (plan.kind === 'conflict') return 'Existing building differs in size: nothing will change';
  const pending = pendingParts(ctx, primary, candidates).length;
  if (plan.kind === 'container') return `Click: add as part of the building here (+${pending} on it)`;
  const base = plan.kind === 'update' ? 'Click: update outline' : 'Click: add building';
  return pending ? `${base} + ${pending} part(s)` : base;
}

export function drawPreview() {
  hover.frame = 0;
  const ctx = getContext();
  const target = hover.target;
  const mapNode = ctx && mapNodeOf(ctx);
  if (!ctx || !target || !hover.svg || !hover.label || !mapNode) return;
  const svg = hover.svg;
  const rect = mapNode.getBoundingClientRect();
  // The overlay covers exactly the map, so shapes never spill over the side panel.
  hover.svg.style.left = `${rect.left}px`;
  hover.svg.style.top = `${rect.top}px`;
  hover.svg.style.width = `${rect.width}px`;
  hover.svg.style.height = `${rect.height}px`;
  const toPoints = (ring: Ring) =>
    ring
      .map((p) => {
        const [x, y] = ctx.project(p);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  while (hover.svg.firstChild) hover.svg.removeChild(hover.svg.firstChild);
  const shapes = [
    ...target.parts.map((part: Candidate, i: number) => ({ part, color: PREVIEW_COLORS[i % PREVIEW_COLORS.length], width: 2, fill: 0.18 })),
    { part: target.primary, color: '#0a84ff', width: 3, fill: 0.28 },
  ];
  [
    { ring: target.replaced, color: '#ff453a' },
    { ring: target.keep, color: '#ffffff' },
  ].forEach(({ ring, color }) => {
    if (!ring) return;
    const outline = document.createElementNS(SVG_NS, 'polygon');
    outline.setAttribute('points', toPoints(ring));
    outline.setAttribute('fill', color);
    outline.setAttribute('fill-opacity', '0.12');
    outline.setAttribute('stroke', color);
    outline.setAttribute('stroke-width', '3');
    outline.setAttribute('stroke-dasharray', '7 5');
    svg.appendChild(outline);
  });
  shapes.forEach(({ part, color, width, fill }) => {
    const polygon = document.createElementNS(SVG_NS, 'polygon');
    polygon.setAttribute('points', toPoints(part.ring));
    polygon.setAttribute('fill', color);
    polygon.setAttribute('fill-opacity', String(fill));
    polygon.setAttribute('stroke', color);
    polygon.setAttribute('stroke-width', String(width));
    polygon.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(polygon);
  });
  hover.svg.style.display = 'block';
  // Hovering a menu entry only outlines the footprints: the menu has its own popover.
  if (target.text) {
    hover.label.textContent = target.text;
    hover.label.style.display = 'block';
    hover.label.style.left = `${hover.x + 16}px`;
    hover.label.style.top = `${hover.y + 18}px`;
    document.documentElement.classList.add('building-picker-armed');
  } else {
    hover.label.style.display = 'none';
    document.documentElement.classList.remove('building-picker-armed');
  }
  hover.frame = requestAnimationFrame(drawPreview);
}

export async function refreshPreview() {
  const ctx = getContext();
  if (!ctx || !hover.inMap || gate.busy) return;
  const sequence = ++hover.sequence;
  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return;
  const rect = mapNode.getBoundingClientRect();
  const x = hover.x - rect.left;
  const y = hover.y - rect.top;
  const loc = ctx.projection.invert([x, y]);
  try {
    if (!hover.cache || distanceMeters(hover.cache.loc, loc) > 3) {
      const list = await fetchCandidatesWide(loc);
      if (sequence !== hover.sequence) return;
      await fetchAddresses(list);
      if (sequence !== hover.sequence) return;
      hover.cache = { loc, list };
    }
    const candidates = rankCandidates(hover.cache.list, loc);
    const radius = Math.min(
      Math.max(CONFIG.searchRadiusPx * metersPerPixel(ctx, x, y), 0.5),
      CONFIG.maxRadiusMeters,
    );
    const nearby = candidates.filter((c) => c.distance <= radius + 0.05);
    if (!nearby.length) {
      hover.target = null;
      hidePreviewShapes();
      return;
    }
    const primary = choosePrimary(nearby, candidates);
    const parts = overlappingParts(primary, candidates);
    const target: PreviewTarget = { loc, primary, candidates, parts };
    const record = addressFor([primary, ...parts]);
    const where = record ? [record.street, record.number].filter(Boolean).join(', ') : '';
    const floors = record && record.levels ? `${record.levels} floor${record.levels === 1 ? '' : 's'}` : '';
    const extra = [where, record && record.name, floors].filter(Boolean).join(' · ');
    target.text = `${describe(primary)}${extra ? `\n${extra}` : ''}\n${previewAction(ctx, target)}`;
    hover.target = target;
    if (!hover.frame) hover.frame = requestAnimationFrame(drawPreview);
  } catch (err) {
    console.warn('[building-picker] preview failed', err);
  }
}

export function hidePreviewShapes() {
  cancelAnimationFrame(hover.frame);
  hover.frame = 0;
  if (!hover.svg || !hover.label) return;
  hover.svg.style.display = 'none';
  hover.label.style.display = 'none';
  document.documentElement.classList.remove('building-picker-armed');
}

export function schedulePreview() {
  clearTimeout(hover.timer);
  hover.timer = setTimeout(refreshPreview, 90);
}

/**
 * With the panel open, holding the modifier over the map outlines the footprint under the cursor, in the
 * map and in the panel, changes the cursor, and labels what a click would do. Returns whether it took over.
 */
function composeHover(ctx: EditorContext, armed: boolean) {
  if (!compose.open) return false;
  if (!armed || !hover.inMap) {
    hidePreview();
    composeHoverEnd();
    return true;
  }
  ensurePreviewElements();
  const step = composeHoverAt(ctx, hover.x, hover.y);
  if (!step || !hover.label) {
    hidePreviewShapes();
    return true;
  }
  hover.label.textContent = step.blocked ? step.text : `${step.text}\nClick to change it`;
  hover.label.style.display = 'block';
  hover.label.style.left = `${hover.x + 16}px`;
  hover.label.style.top = `${hover.y + 18}px`;
  return true;
}

export function updateHover(event: MouseEvent) {
  const ctx = getContext();
  if (!ctx) return;
  hover.x = event.clientX;
  hover.y = event.clientY;
  hover.inMap = overMap(ctx, event.target);
  const armed = Boolean(event[CONFIG.modifierKey]);
  if (composeHover(ctx, armed)) return;
  if (armed && hover.inMap && !gate.busy) {
    ensurePreviewElements();
    schedulePreview();
  } else {
    hidePreview();
  }
}

export function onKey(event: KeyboardEvent) {
  const modifier = CONFIG.modifierKey.replace('Key', '');
  const isModifier = event.key && event.key.toLowerCase() === modifier;
  if (!isModifier) return;
  const ctx = getContext();
  if (ctx && composeHover(ctx, event.type === 'keydown')) return;
  if (event.type === 'keydown' && hover.inMap && !gate.busy) {
    ensurePreviewElements();
    schedulePreview();
  } else if (event.type === 'keyup') {
    hidePreview();
  }
}
