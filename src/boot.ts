import { composeOnKey, composeToggleAt } from './compose/draw.js';
import { composeApply, composeClose } from './compose/execute.js';
import { composeEnsureUi, composePlace, composeRender } from './compose/panel.js';
import { composeInit, composePlan, composeTogglePromoted } from './compose/plan.js';
import { compose } from './compose/state.js';
import { CONFIG, VERSION } from './config.js';
import { addressCache, addressFor, addressOf, fetchAddresses, streetCache } from './data/addresses.js';
import { fetchCandidatesWide } from './data/arcgis.js';
import { baseFamily, choosePrimary, isBase, overlappingParts, partTags, partUse, representativePoints, stackAbove, supportOf } from './data/candidates.js';
import { getContext, installContextHook } from './editor/context.js';
import { toast } from './editor/toast.js';
import { distanceToRing, openRing, ringArea, ringContains } from './geometry/local.js';
import { ringDifference, ringUnion, unionShape } from './geometry/rings.js';
import { createSnapper } from './geometry/snapper.js';
import { addAsGroup, addAsTwoBuildings, addFootprint, tagsOnlyAt } from './gestures/add.js';
import { onClick } from './gestures/click.js';
import { onContextMenu } from './gestures/context-menu.js';
import { onPointerPhase } from './gestures/events.js';
import { hidePreview, onKey, updateHover } from './gestures/preview.js';
import { newBuildingActions, replaceGeometryAction } from './osm/actions.js';
import { addressTags, applyTagsOnly, fillMissing } from './osm/address-tags.js';
import { addChangesetSource } from './osm/changeset.js';
import { classify, findExistingBuilding, findExistingRelation, isMappedPart, pendingParts } from './osm/existing.js';
import { createMultipolygonBuilding, updateMultipolygonBuilding } from './osm/multipolygon.js';
import { buildTags, heightValue, mergeSource, outlineTags } from './osm/tags.js';

installContextHook();

function start() {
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
  toast(`Building picker ${VERSION} ready. Hold Alt to preview, click to add. Alt+Ctrl: force a new building. Alt+Shift: only address and name. Alt+right click: choose.`);
}

if (window.__buildingPickerExpose) {
  window.__buildingPickerApi = {
    CONFIG,
    ringContains,
    ringArea,
    distanceToRing,
    buildTags,
    heightValue,
    openRing,
    overlappingParts,
    choosePrimary,
    partTags,
    supportOf,
    isMappedPart,
    isBase,
    createSnapper,
    classify,
    addFootprint,
    newBuildingActions,
    replaceGeometryAction,
    findExistingBuilding,
    representativePoints,
    pendingParts,
    ringDifference,
    addAsTwoBuildings,
    ringUnion,
    unionShape,
    findExistingRelation,
    updateMultipolygonBuilding,
    createMultipolygonBuilding,
    addAsGroup,
    compose,
    composeInit,
    composePlan,
    composeApply,
    composeClose,
    composeTogglePromoted,
    composeToggleAt,
    composeEnsureUi,
    composeRender,
    partUse,
    stackAbove,
    outlineTags,
    addressCache,
    streetCache,
    fetchAddresses,
    addressOf,
    addressFor,
    addressTags,
    fillMissing,
    applyTagsOnly,
    tagsOnlyAt,
    mergeSource,
    baseFamily,
    fetchCandidatesWide,
    addChangesetSource,
  };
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
