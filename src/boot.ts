import { composeOnKey, composeOnPointer } from './compose/draw.js';
import { composePlace } from './compose/panel.js';
import { CONFIG, VERSION } from './config.js';
import { getContext, installContextHook } from './editor/context.js';
import { toast } from './editor/toast.js';
import { onClick } from './gestures/click.js';
import { onContextMenu } from './gestures/context-menu.js';
import { onPointerPhase } from './gestures/events.js';
import { hidePreview, onKey, updateHover } from './gestures/preview.js';

installContextHook();

function start() {
  // First, so that the round apply button stops its events before anything else on the page sees them.
  ['pointermove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'].forEach((type) => document.addEventListener(type, composeOnPointer as EventListener, true));
  document.addEventListener('contextmenu', onContextMenu, true);
  document.addEventListener('pointermove', updateHover, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('keyup', onKey, true);
  window.addEventListener('blur', hidePreview);
  document.addEventListener('pointerdown', onPointerPhase, true);
  document.addEventListener('pointerup', onPointerPhase, true);
  document.addEventListener('mousedown', onPointerPhase, true);
  document.addEventListener('mouseup', onPointerPhase, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', composeOnKey, true);
  window.addEventListener('resize', composePlace);
  const build = import.meta.env.DEV ? `${VERSION} (dev server)` : VERSION;
  toast(`Building picker ${build} ready. Hold Alt to preview, click to add. Alt+Ctrl: force a new building. Alt+Shift: only address and name. Alt+right click: choose.`);
}

const startedAt = Date.now();

const timer = setInterval(() => {
  if (getContext()) {
    clearInterval(timer);
    start();
  } else if (Date.now() - startedAt > CONFIG.contextTimeoutMs) {
    clearInterval(timer);
    toast('Building picker could not find the iD editor context.');
  }
}, 500);
