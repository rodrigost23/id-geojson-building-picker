import { composeToggleAt } from '../compose/draw.js';
import { compose } from '../compose/state.js';
import { CONFIG } from '../config.js';
import { fetchAddresses } from '../data/addresses.js';
import { fetchCandidatesWide } from '../data/arcgis.js';
import { choosePrimary } from '../data/candidates.js';
import { getContext } from '../editor/context.js';
import { gate } from '../editor/state.js';
import { toast } from '../editor/toast.js';
import { addFootprint, tagsOnlyAt } from './add.js';
import { mapNodeOf, metersPerPixel, shouldHandle, swallow } from './events.js';
import { hidePreview, hover, schedulePreview } from './preview.js';
import { addChangesetSource } from '../osm/changeset.js';

export async function onClick(event: MouseEvent) {
  const ctx = getContext();
  if (!ctx || !shouldHandle(ctx, event)) return;
  swallow(event);
  if (compose.open) {
    composeToggleAt(ctx, event);
    return;
  }
  if (gate.busy) return;
  hidePreview();

  const mapNode = mapNodeOf(ctx);
  if (!mapNode) return;
  const rect = mapNode.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const loc = ctx.projection.invert([x, y]);
  const radius = Math.min(
    Math.max(CONFIG.searchRadiusPx * metersPerPixel(ctx, x, y), 0.5),
    CONFIG.maxRadiusMeters,
  );

  gate.busy = true;
  try {
    const candidates = await fetchCandidatesWide(loc);
    const nearby = candidates.filter((c) => c.distance <= radius + 0.05);
    if (!nearby.length) {
      toast('No building footprint near this point.');
      return;
    }
    const primary = choosePrimary(nearby, candidates);
    await fetchAddresses(candidates);
    if (event.shiftKey) {
      tagsOnlyAt(ctx, loc, primary, candidates);
      return;
    }
    const before = ctx.graph();
    ctx.batch(() => addFootprint(ctx, loc, primary, candidates, Boolean(event[CONFIG.forceNewKey])));
    if (ctx.graph() !== before) addChangesetSource(ctx);
  } catch (err) {
    console.error('[building-picker]', err);
    toast(`Request failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    gate.busy = false;
    hover.cache = null;
    if (hover.inMap && event[CONFIG.modifierKey]) schedulePreview();
  }
}
