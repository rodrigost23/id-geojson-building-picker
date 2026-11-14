import { CONFIG } from '../config.js';
import { getContext } from '../editor/context.js';
import { distanceMeters } from '../geometry/local.js';

export function metersPerPixel(ctx, x, y) {
  const a = ctx.projection.invert([x, y]);
  const b = ctx.projection.invert([x + 1, y]);
  return distanceMeters(a, b);
}

// Event handling.

export function mapNodeOf(ctx) {
  return ctx.mapNode();
}

/** True when the event target is the map. Rapid can put events on the wrapper div instead of the canvas. */
export function overMap(ctx, target) {
  if (!(target instanceof Node)) return false;
  const mapNode = mapNodeOf(ctx);
  if (mapNode && mapNode.contains(target)) return true;
  const wrapper = target instanceof Element ? target.closest('.main-map') : null;
  return Boolean(wrapper);
}

export function shouldHandle(ctx, event) {
  return Boolean(event[CONFIG.modifierKey] && event.button === 0 && overMap(ctx, event.target));
}

export function swallow(event) {
  event.preventDefault();
  event.stopPropagation();
}

/** Alt + right button on the map: opens the list of footprints to choose from. */
export function isChoiceGesture(ctx, event) {
  return Boolean(event[CONFIG.modifierKey] && event.button === 2 && overMap(ctx, event.target));
}

export function onPointerPhase(event) {
  const ctx = getContext();
  if (ctx && (shouldHandle(ctx, event) || isChoiceGesture(ctx, event))) swallow(event);
}
