import type { AddressFields } from './compose/types.js';
import type { Tags } from './types.js';

import { version } from '../package.json';

/** The version in package.json, which is also the header version of the built userscript. */
export const VERSION: string = version;

/** The modifier keys a mouse event reports. */
export type ModifierKey = 'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey';

export const CONFIG = {
  /** Modifier that must be held while clicking: altKey, ctrlKey, shiftKey or metaKey. */
  modifierKey: 'altKey' as ModifierKey,
  /** Extra modifier that always creates a new building instead of updating an existing one. */
  forceNewKey: 'ctrlKey' as ModifierKey,
  /** Feature service layer queried on click. */
  serviceUrl:
    'https://services5.arcgis.com/mgrvZxGU0bSJbVld/arcgis/rest/services/Quadras_Lotes_Edificacoes/FeatureServer/0/query',
  /** Property that holds the building height in meters. */
  heightProperty: 'ALTURA',
  /** Property that holds the feature type, such as A101 - EDIFICACAO. */
  typeProperty: 'Tipo',
  /** Add a height tag when the property holds a usable value. */
  addHeight: true,
  /** Heights at or below this value are ignored. */
  minHeight: 2,
  /** Tags used when the feature type has no entry in typeTags. */
  baseTags: { building: 'yes' } as Tags,
  /** OSM tags per feature type code, used when a new building is created. */
  typeTags: {
    A101: { building: 'yes' },
    A103: { 'building:part': 'yes' },
    A113: { building: 'construction' },
    A119: { building: 'roof' },
    A120: { building: 'roof' },
    A121: { building: 'warehouse' },
    A122: { 'building:part': 'yes' },
    A104: { 'building:part': 'yes' },
    A105: { 'building:part': 'yes' },
  } as Record<string, Tags>,
  /** Feature types that are building bodies. Every other type is a part standing on a body. */
  baseCodes: ['A101', 'A102', 'A113', 'A121'],
  /** Feature types never brought in as parts. A ventilation shaft is a void, not a body. */
  neverCodes: ['A112'],
  /** Feature types left out of a building unless the user includes them. */
  optionalCodes: ['A111', 'A114', 'A115', 'A116', 'A117', 'A120', 'H805'],
  /** Value of building:part per feature type, when it is not yes. */
  partKinds: { A119: 'roof', A120: 'roof' } as Record<string, string>,
  /** Roof pieces of two bases whose heights differ by at most this many meters are merged by default. */
  minHoleArea: 3,
  unionDefaultSpread: 1,
  /** A part that does not overlap a base but lies this close to it still belongs to that base. */
  attachMeters: 1,
  /** Cadastre layers that hold the door numbers and the street of each footprint (key CLNP). */
  doorsUrl: 'https://pgeo3.rio.rj.gov.br/arcgis/rest/services/CadLog/Numero_de_porta/MapServer/0/query',
  streetsUrl: 'https://pgeo3.rio.rj.gov.br/arcgis/rest/services/CadLog/Trechos_Logradouros/MapServer/0/query',
  /** Values of addr:city and addr:state for every footprint of the service. */
  city: 'Rio de Janeiro',
  state: 'RJ',
  /** Tags filled from the cadastre by default. A tag the building already has is never overwritten. */
  addressFields: { street: true, number: true, suburb: true, city: true, postcode: true, levels: true, name: true } as AddressFields,
  /** Credited in the source tag of every object the script touches and in the changeset source. Empty to turn off. */
  sourceTag: 'IPP',
  /** Group names in the cadastre that are internal notes and not the name of a building. */
  junkNames: /^(FDS\b|EM CONSTRU)/i,
  /**
   * Abbreviations the cadastre uses in building names, and the word each one stands for. OSM wants names spelled out,
   * and leaves abbreviating to whoever shows the map. A word is only changed when it is the whole abbreviation,
   * with its period, so "Med." is left alone.
   */
  nameExpansions: [['Ed.', 'Edifício']] as [string, string][],
  /** Order in which overlapping footprints are preferred as the main building. */
  typePriority: ['A101', 'A121', 'A113', 'A119', 'A120', 'A122', 'A103', 'A104', 'A105'],
  /**
   * A footprint counts as a base or lot outline, and is skipped as the main
   * building, when it holds footprints at least this many meters taller
   * whose area is at most 1 / ratio of its own, and there are at least this
   * many such footprints that do not sit inside one another.
   */
  baseDetection: [10, 2, 2] as [number, number, number],
  // With a single taller body, the low footprint must be at least this many times
  // larger than that body to count as a base.
  singleBodyAreaRatio: 3,
  // A footprint detected as a base or lot (a yard holding taller buildings) is added
  // alone when it is the one under the cursor, and never as a part of the buildings
  // standing on it. What you point at is what gets added.
  skipBases: true,
  // How the building outline height is handled when building parts exist.
  // max: the outline height is raised to the tallest part, as the OSM wiki requires.
  // leave: the outline gets no height from this script and parts carry the heights.
  outlineHeight: 'max' as 'max' | 'leave',
  /** Search radius around the cursor, in screen pixels. */
  searchRadiusPx: 12,
  /** Upper limit for the search radius, in meters. */
  maxRadiusMeters: 15,
  /**
   * The service is asked for this radius, at least, and the answer is kept. A later point is served from it when its
   * own search circle lies inside, so points up to this radius minus the search radius away need no request.
   */
  cacheRadiusMeters: 40,
  /** Searches kept in the browser. The oldest are dropped first. */
  cacheMaxSearches: 3000,
  /** A footprint under the click that is larger than the search radius is searched whole, up to this far from its center. */
  maxWidenMeters: 150,
  /** A part that covers at least this share of the footprint it stands on fills it: only slivers would be left of it. */
  fillShare: 0.85,
  /** Existing nodes closer than this to a new vertex are kept instead of replaced. */
  reuseNodeMeters: 0.5,
  /** A new vertex closer than this to an existing building node becomes that same node. */
  snapMeters: 0.3,
  /** A new vertex closer than this to an existing building edge is inserted into that edge. */
  snapEdgeMeters: 0.15,
  /** Minimum and maximum footprint area relative to the existing building that may replace it. */
  replaceAreaRatio: [0.2, 5] as [number, number],
  /** Coordinate decimals kept for created nodes. */
  precision: 7,
  /** Milliseconds the context lookup keeps retrying before reporting a problem. */
  contextTimeoutMs: 30000,
};
