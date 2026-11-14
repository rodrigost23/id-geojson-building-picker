// The functions the suites call, gathered in one object so a suite reads api.name.
import { composeApplyHit, composeDraw, composeOnPointer, composeStepFor, composeToggleAt } from '../src/compose/draw.js';
import { composeApply, composeClose } from '../src/compose/execute.js';
import { composeEnsureUi, composeHighlightRow, composeOpen, composeRefresh, composeRender } from '../src/compose/panel.js';
import { composeBuildingRoot, composeCanReshape, composeCanStandAlone, composeStandAlone, composeLosses, composeNormalize, composeOwners, composePartState, composeSetBase, composeSetPart, composeSplit, composeToggle, composeUnsplit } from '../src/compose/choices.js';
import { composeInit, composePlan } from '../src/compose/plan.js';
import { composePlanFor, composeShortcutApply, composeSummary, shortcutState } from '../src/compose/shortcuts.js';
import { compose } from '../src/compose/state.js';
import { CONFIG } from '../src/config.js';
import { addressCache, addressFor, addressOf, expandName, fetchAddresses, streetCache } from '../src/data/addresses.js';
import { clearCache } from '../src/data/cache.js';
import { fetchCandidates, fetchCandidatesWide } from '../src/data/arcgis.js';
import { baseFamily, choosePrimary, isBase, overlappingParts, partTags, partUse, representativePoints, stackAbove, supportOf } from '../src/data/candidates.js';
import { distanceToRing, openRing, ringArea, ringContains } from '../src/geometry/local.js';
import { ringDifference, ringUnion, unionShape } from '../src/geometry/rings.js';
import { createSnapper } from '../src/geometry/snapper.js';
import { addAsGroup, addAsTwoBuildings, addFootprint, tagsOnlyAt } from '../src/gestures/add.js';
import { newBuildingActions, replaceGeometryAction } from '../src/osm/actions.js';
import { addressTags, applyTagsOnly, fillMissing } from '../src/osm/address-tags.js';
import { addChangesetSource } from '../src/osm/changeset.js';
import { classify, findExistingBuilding, findExistingRelation, isMappedPart, pendingParts } from '../src/osm/existing.js';
import { createMultipolygonBuilding, updateMultipolygonBuilding } from '../src/osm/multipolygon.js';
import { buildTags, heightValue, mergeSource, outlineTags } from '../src/osm/tags.js';

export const api = {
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
  composeCanReshape,
  composeBuildingRoot,
  composeCanStandAlone,
  composeStandAlone,
  composeLosses,
  composeNormalize,
  composeOwners,
  composePartState,
  composeSetBase,
  composeSetPart,
  composeSplit,
  composeToggle,
  composeUnsplit,
  composeToggleAt,
  composeApplyHit,
  composeDraw,
  composeOnPointer,
  composeStepFor,
  composeHighlightRow,
  composeOpen,
  composeRefresh,
  composePlanFor,
  composeShortcutApply,
  composeSummary,
  shortcutState,
  composeEnsureUi,
  composeRender,
  partUse,
  stackAbove,
  outlineTags,
  addressCache,
  streetCache,
  fetchAddresses,
  expandName,
  addressOf,
  addressFor,
  addressTags,
  fillMissing,
  applyTagsOnly,
  tagsOnlyAt,
  mergeSource,
  baseFamily,
  fetchCandidates,
  fetchCandidatesWide,
  clearCache,
  addChangesetSource,
};
