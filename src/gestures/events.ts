import { CONFIG } from '../config.js';
import { getContext } from '../editor/context.js';
import { distanceMeters } from '../geometry/local.js';
import type { EditorContext } from '../types.js';

export function metersPerPixel(ctx: EditorContext, x: number, y: number) {
  const a = ctx.projection.invert([x, y]);
  const b = ctx.projection.invert([x + 1, y]);
  return distanceMeters(a, b);
}

// Event handling.

export function mapNodeOf(ctx: EditorContext) {
  return ctx.mapNode();
}

/** True when the event target is the map. Rapid can put events on the wrapper div instead of the canvas. */
export function overMap(ctx: EditorContext, target: EventTarget | null) {
  if (!(target instanceof Node)) return false;
  const mapNode = mapNodeOf(ctx);
  if (mapNode && mapNode.contains(target)) return true;
  const wrapper = target instanceof Element ? target.closest('.main-map') : null;
  return Boolean(wrapper);
}

export function shouldHandle(ctx: EditorContext, event: MouseEvent) {
  return Boolean(event[CONFIG.modifierKey] && event.button === 0 && overMap(ctx, event.target));
}

export function swallow(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

/** Alt + right button on the map: opens the list of footprints to choose from. */
export function isChoiceGesture(ctx: EditorContext, event: MouseEvent) {
  return Boolean(event[CONFIG.modifierKey] && event.button === 2 && overMap(ctx, event.target));
}

export function onPointerPhase(event: MouseEvent) {
  const ctx = getContext();
  if (ctx && (shouldHandle(ctx, event) || isChoiceGesture(ctx, event))) swallow(event);
}
