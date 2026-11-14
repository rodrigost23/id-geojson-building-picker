import { composeOpen } from '../compose/panel.js';
import { composeInit } from '../compose/plan.js';
import { compose } from '../compose/state.js';
import { CONFIG } from '../config.js';
import { fetchAddresses } from '../data/addresses.js';
import { fetchCandidatesWide } from '../data/arcgis.js';
import { getContext } from '../editor/context.js';
import { gate } from '../editor/state.js';
import { toast } from '../editor/toast.js';
import { isChoiceGesture, mapNodeOf, metersPerPixel, swallow } from './events.js';
import { hidePreview, hover } from './preview.js';

/** Alt + right click on the map: opens the compose panel for the footprints there. */
export async function onContextMenu(event: MouseEvent) {
  const ctx = getContext();
  if (!ctx || !isChoiceGesture(ctx, event)) return;
  swallow(event);
  if (gate.busy) return;
  hidePreview();
  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return;
  const rect = mapNode.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const loc = ctx.projection.invert([x, y]);
  const radius = Math.min(Math.max(CONFIG.searchRadiusPx * metersPerPixel(ctx, x, y), 0.5), CONFIG.maxRadiusMeters);
  gate.busy = true;
  try {
    const candidates = await fetchCandidatesWide(loc);
    const nearby = candidates.filter((c) => c.distance <= radius + 0.05);
    if (!nearby.length) {
      toast('No building footprint near this point.');
      return;
    }
    await fetchAddresses(candidates);
    composeInit(loc, candidates, nearby);
    compose.click = { x: event.clientX, y: event.clientY };
    composeOpen();
  } catch (err) {
    console.error('[building-picker]', err);
    toast(`Request failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    gate.busy = false;
    hover.cache = null;
  }
}
