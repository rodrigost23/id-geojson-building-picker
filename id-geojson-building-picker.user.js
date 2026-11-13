// ==UserScript==
// @name         iD building picker (Rio edificacoes)
// @namespace    id-geojson-building-picker
// @version      0.13.2
// @updateURL    https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @downloadURL  https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @description  Hold Alt over a building in iD or Rapid to preview its footprint from the Rio de Janeiro buildings service, then click to add it. A footprint inside an existing building becomes a building:part of it, tiers on top become parts, and new vertices connect to nodes and edges already there. Alt+Ctrl+click always creates a new building. Address, building levels and name come from the Rio cadastre and are filled by default, and every edit is credited to IPP in the object tag source and in the changeset source. Alt+Shift+click only updates the address and name of the building already mapped there. Alt+right click opens a panel (Alt+click on a footprint then changes its state) to choose the footprints, merge bases and roof pieces, and decide what happens to a building already mapped there.
// @match        https://www.openstreetmap.org/id*
// @match        https://ideditor.netlify.app/*
// @match        https://ideditor-release.netlify.app/*
// @match        https://rapideditor.org/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const VERSION = '0.13.2';

  const CONFIG = {
    /** Modifier that must be held while clicking: altKey, ctrlKey, shiftKey or metaKey. */
    modifierKey: 'altKey',
    /** Extra modifier that always creates a new building instead of updating an existing one. */
    forceNewKey: 'ctrlKey',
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
    baseTags: { building: 'yes' },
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
    },
    /** Feature types that are building bodies. Every other type is a part standing on a body. */
    baseCodes: ['A101', 'A102', 'A113', 'A121'],
    /** Feature types never brought in as parts. A ventilation shaft is a void, not a body. */
    neverCodes: ['A112'],
    /** Feature types left out of a building unless the user includes them. */
    optionalCodes: ['A111', 'A114', 'A115', 'A116', 'A117', 'A120', 'H805'],
    /** Value of building:part per feature type, when it is not yes. */
    partKinds: { A119: 'roof', A120: 'roof' },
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
    addressFields: { street: true, number: true, suburb: true, city: true, postcode: true, levels: true, name: true },
    /** Credited in the source tag of every object the script touches and in the changeset source. Empty to turn off. */
    sourceTag: 'IPP',
    /** Group names in the cadastre that are internal notes and not the name of a building. */
    junkNames: /^(FDS\b|EM CONSTRU)/i,
    /** Order in which overlapping footprints are preferred as the main building. */
    typePriority: ['A101', 'A121', 'A113', 'A119', 'A120', 'A122', 'A103', 'A104', 'A105'],
    /**
     * A footprint counts as a base or lot outline, and is skipped as the main
     * building, when it holds footprints at least this many meters taller
     * whose area is at most 1 / ratio of its own, and there are at least this
     * many such footprints that do not sit inside one another.
     */
    baseDetection: [10, 2, 2],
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
    outlineHeight: 'max',
    /** Search radius around the cursor, in screen pixels. */
    searchRadiusPx: 12,
    /** Upper limit for the search radius, in meters. */
    maxRadiusMeters: 15,
    /** A footprint under the click that is larger than the search radius is searched whole, up to this far from its center. */
    maxWidenMeters: 150,
    /** Existing nodes closer than this to a new vertex are kept instead of replaced. */
    reuseNodeMeters: 0.5,
    /** A new vertex closer than this to an existing building node becomes that same node. */
    snapMeters: 0.3,
    /** A new vertex closer than this to an existing building edge is inserted into that edge. */
    snapEdgeMeters: 0.15,
    /** Minimum and maximum footprint area relative to the existing building that may replace it. */
    replaceAreaRatio: [0.2, 5],
    /** Coordinate decimals kept for created nodes. */
    precision: 7,
    /** Milliseconds the context lookup keeps retrying before reporting a problem. */
    contextTimeoutMs: 30000,
  };

  /**
   * The openstreetmap.org embed keeps the editor context in a closure, so it is
   * captured by wrapping the factory function on the global iD namespace.
   */
  function installContextHook() {
    function wrapNamespace(namespace) {
      if (!namespace || typeof namespace !== 'object') return namespace;
      return new Proxy(namespace, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (prop === 'coreContext' && typeof value === 'function') {
            return function (...args) {
              const created = value.apply(this, args);
              window.__buildingPickerContext = created;
              return created;
            };
          }
          return value;
        },
      });
    }

    if (Object.getOwnPropertyDescriptor(window, 'iD')) return;
    let stored;
    Object.defineProperty(window, 'iD', {
      configurable: true,
      enumerable: true,
      get() {
        return stored;
      },
      set(value) {
        stored = wrapNamespace(value);
      },
    });
  }

  installContextHook();

  let busy = false;

  function wrapIdContext(raw) {
    let batch = null;
    return {
      raw,
      lib: window.iD,
      graph: () => raw.graph(),
      history: () => raw.history(),
      perform: (...args) => {
        if (batch && batch.count++ > 0) return raw.replace(...args);
        return raw.perform(...args);
      },
      /** Runs fn so that every perform inside it becomes one undo step. */
      batch: (fn) => {
        batch = { count: 0, select: null };
        try {
          fn();
        } finally {
          const pending = batch.select;
          batch = null;
          if (pending) raw.enter(window.iD.modeSelect(raw, pending));
        }
      },
      select: (ids) => {
        if (batch) batch.select = ids;
        else raw.enter(window.iD.modeSelect(raw, ids));
      },
      projection: raw.projection,
      project: (loc) => raw.projection(loc),
      mapNode: () => raw.container().select('.main-map').node(),
      /** Opens the editor's own context menu at a point of the map, in map pixels. */
      showMenu: (point, loc, operations) => raw.ui().showEditMenu(point, 'touch', operations),
      closeMenu: () => raw.ui().closeEditMenu(),
    };
  }

  function wrapRapidContext(raw, rapid) {
    const editor = raw.systems.editor;
    const Extent = raw.viewport.visibleExtent().constructor;
    let batch = null;
    return {
      raw,
      lib: {
        osmNode: rapid.osmNode,
        osmWay: rapid.osmWay,
        osmRelation: rapid.osmRelation,
        actionDeleteRelation: rapid.actionDeleteRelation,
        actionAddEntity: rapid.actionAddEntity,
        actionDeleteWay: rapid.actionDeleteWay,
        geoExtent: Extent,
      },
      graph: () => editor.staging.graph,
      history: () => ({ intersects: (extent) => editor.intersects(extent) }),
      perform: (...args) => {
        const last = args[args.length - 1];
        const annotation = typeof last === 'string' ? args.pop() : '';
        editor.perform(...args);
        if (batch) {
          batch.annotation = annotation || batch.annotation;
          batch.performed = true;
        } else {
          editor.commit({ annotation, selectedIDs: [] });
        }
      },
      /** Runs fn so that every perform inside it becomes one undo step. */
      batch: (fn) => {
        batch = { annotation: '', performed: false, select: null };
        try {
          fn();
        } finally {
          const done = batch;
          batch = null;
          if (done.performed) editor.commit({ annotation: done.annotation, selectedIDs: [] });
          if (done.select) raw.enter('select-osm', { selection: { osm: done.select } });
        }
      },
      select: (ids) => {
        if (batch) batch.select = ids;
        else raw.enter('select-osm', { selection: { osm: ids } });
      },
      projection: { invert: (point) => raw.viewport.unproject(point) },
      project: (loc) => raw.viewport.project(loc),
      mapNode: () =>
        Array.from(document.querySelectorAll('.supersurface canvas')).find(
          (el) => el.getBoundingClientRect().width > 0,
        ) || document.querySelector('.main-map'),
      showMenu: (point, loc, operations) => {
        const ui = raw.systems.ui;
        ui.EditMenu.close();
        ui.EditMenu.anchorLoc(loc).triggerType('touch').operations(operations);
        ui.Overmap.$parent.call(ui.EditMenu);
      },
      closeMenu: () => {
        raw.systems.ui.EditMenu.close();
        const stale = document.querySelector('.over-map .edit-menu');
        if (stale) stale.remove();
      },
    };
  }

  let wrapped = null;

  function getContext() {
    const rapidRaw = window.rapidContext;
    const rapid = window.Rapid;
    if (rapidRaw && rapid && rapidRaw.systems && rapidRaw.systems.editor && rapidRaw.viewport) {
      if (!wrapped || wrapped.raw !== rapidRaw) wrapped = wrapRapidContext(rapidRaw, rapid);
      return wrapped;
    }
    const candidate = window.__buildingPickerContext || window.context || window.id || null;
    const ready =
      candidate &&
      typeof candidate.perform === 'function' &&
      typeof candidate.enter === 'function' &&
      candidate.projection &&
      typeof window.iD === 'object';
    if (!ready) return null;
    if (!wrapped || wrapped.raw !== candidate) wrapped = wrapIdContext(candidate);
    return wrapped;
  }

  function toast(message) {
    console.info('[building-picker]', message);
    let box = document.getElementById('building-picker-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'building-picker-toast';
      box.style.cssText =
        'position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:99999;' +
        'padding:8px 14px;border-radius:6px;background:#222;color:#fff;font:14px sans-serif;' +
        'max-width:80vw;text-align:center;pointer-events:none;opacity:0;transition:opacity 0.2s;';
      document.body.appendChild(box);
    }
    box.textContent = message;
    box.style.opacity = '1';
    clearTimeout(box._hideTimer);
    box._hideTimer = setTimeout(() => {
      box.style.opacity = '0';
    }, 4500);
  }

  // Geometry helpers. Coordinates are [lon, lat]; local math uses meters.

  const METERS_PER_DEGREE = 111320;

  /**
   * @param {number[]} origin
   * @param {number[]} point
   * @returns {number[]}
   */
  function toLocal(origin, point) {
    const scale = Math.cos((origin[1] * Math.PI) / 180) * METERS_PER_DEGREE;
    return [(point[0] - origin[0]) * scale, (point[1] - origin[1]) * METERS_PER_DEGREE];
  }

  function distanceMeters(a, b) {
    const [x, y] = toLocal(a, b);
    return Math.hypot(x, y);
  }

  function ringContains(ring, point) {
    const [x, y] = point;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      const crosses = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (crosses) inside = !inside;
    }
    return inside;
  }

  function ringArea(ring) {
    const local = ring.map((p) => toLocal(ring[0], p));
    let sum = 0;
    for (let i = 0, j = local.length - 1; i < local.length; j = i++) {
      sum += local[j][0] * local[i][1] - local[i][0] * local[j][1];
    }
    return Math.abs(sum) / 2;
  }

  function segmentDistance(p, a, b) {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const len2 = abx * abx + aby * aby;
    let t = len2 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby));
  }

  function distanceToRing(ring, point) {
    const local = ring.map((p) => toLocal(point, p));
    let best = Infinity;
    for (let i = 0; i < local.length - 1; i++) {
      best = Math.min(best, segmentDistance([0, 0], local[i], local[i + 1]));
    }
    return best;
  }

  function ringBounds(ring) {
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  function boundsOverlap(a, b) {
    return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
  }

  /**
   * @param {any} geometry
   * @returns {number[][]}
   */
  function outerRing(geometry) {
    if (geometry.type === 'Polygon') return geometry.coordinates[0];
    if (geometry.type === 'MultiPolygon') return geometry.coordinates[0][0];
    return [];
  }

  // Source data.

  function typeCode(props) {
    return String(props[CONFIG.typeProperty] || '').split(' ')[0];
  }

  function priorityOf(code) {
    const index = CONFIG.typePriority.indexOf(code);
    return index === -1 ? CONFIG.typePriority.length : index;
  }

  function heightValue(props) {
    const raw = Number(props[CONFIG.heightProperty]);
    if (!CONFIG.addHeight || !Number.isFinite(raw) || raw <= CONFIG.minHeight) return null;
    return String(Math.round(raw * 10) / 10);
  }

  /**
   * @param {Record<string, unknown>} props
   * @param {boolean} asPart
   * @returns {Record<string, string>}
   */
  function buildTags(props, asPart) {
    const base = asPart
      ? { 'building:part': 'yes' }
      : CONFIG.typeTags[typeCode(props)] || CONFIG.baseTags;
    const tags = { ...base };
    const height = heightValue(props);
    if (height) tags.height = height;
    if (CONFIG.sourceTag) tags.source = CONFIG.sourceTag;
    return tags;
  }

  function withSource(tags) {
    return CONFIG.sourceTag ? { ...tags, source: CONFIG.sourceTag } : tags;
  }

  /** Adds one value to a semicolon list, unless it is already there. */
  function mergeSource(current, value) {
    const parts = String(current || '').split(';').map((part) => part.trim()).filter(Boolean);
    if (!value || parts.some((part) => part.toLowerCase() === value.toLowerCase())) return parts.join(';');
    return [...parts, value].join(';');
  }

  /**
   * Credits the source in the changeset the way iD does for the imagery it records: the
   * value is merged into the source preference iD reads when the changeset is opened,
   * and into the changeset itself when it is already open.
   */
  function addChangesetSource(ctx) {
    const value = CONFIG.sourceTag;
    if (!value) return;
    try {
      const iD = (ctx && ctx.lib) || window.iD;
      const prefs = iD && iD.prefs;
      if (typeof prefs === 'function') {
        const date = Number(prefs('commentDate')) || 0;
        // iD forgets the comment, hashtags and source after two days, and so does this.
        if (date > Date.now() || Date.now() - date > 2 * 86400 * 1000) {
          prefs('comment', null);
          prefs('hashtags', null);
          prefs('source', null);
        }
        prefs('source', mergeSource(prefs('source'), value));
        prefs('commentDate', Date.now());
      }
      if (ctx.changeset && ctx.changeset.tags && typeof ctx.changeset.update === 'function') {
        ctx.changeset = ctx.changeset.update({ tags: { ...ctx.changeset.tags, source: mergeSource(ctx.changeset.tags.source, value) } });
      }
    } catch (err) {
      console.warn('[building-picker] could not set the changeset source', err);
    }
  }

  // Address data. The footprint service holds a cadastre code (CLNP: six digits for the
  // street, five for the door). Two cadastre layers turn it into street, number, suburb,
  // postcode, number of floors and building name. Every request fails soft.

  const addressCache = new Map();
  const streetCache = new Map();

  /** @returns {string | null} */
  function clnpOf(item) {
    const code = String((item.props && item.props.CLNP) || '').trim();
    return /^\d{11}$/.test(code) ? code : null;
  }

  function sqlList(values) {
    return values.map((value) => (typeof value === 'number' ? String(value) : `'${String(value).replace(/'/g, "''")}'`)).join(',');
  }

  async function queryRows(url, where, fields) {
    const params = new URLSearchParams({ where, outFields: fields, returnGeometry: 'false', f: 'json' });
    const response = await fetch(`${url}?${params.toString()}`);
    if (!response.ok) throw new Error(`Service answered ${response.status}`);
    const data = await response.json();
    return (Array.isArray(data.features) ? data.features : []).map((feature) => feature.attributes || {});
  }

  function cleanText(value) {
    const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return text || null;
  }

  function formatPostcode(value) {
    const digits = String(value == null ? '' : value).replace(/\D/g, '');
    return digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : null;
  }

  /** The door row that describes the building itself: no complement, with a floor count. */
  function pickDoor(rows) {
    const score = (row) => (cleanText(row.compl_np) ? 0 : 2) + (Number(row.num_pavimentos) > 0 ? 1 : 0);
    return rows.slice().sort((a, b) => score(b) - score(a))[0];
  }

  /** @param {any[]} items footprints of the service */
  async function fetchAddresses(items) {
    const wanted = [...new Set(items.map(clnpOf).filter(Boolean))].filter((code) => !addressCache.has(code)).slice(0, 80);
    if (!wanted.length) return;
    try {
      const doors = await queryRows(
        CONFIG.doorsUrl,
        `clnp IN (${sqlList(wanted)})`,
        'clnp,np,nome_grupo,num_pavimentos,cep,cod_trecho,compl_np',
      );
      const streets = [...new Set(doors.map((row) => row.cod_trecho).filter((id) => Number.isFinite(Number(id)) && !streetCache.has(Number(id))).map(Number))];
      if (streets.length) {
        const rows = await queryRows(CONFIG.streetsUrl, `cod_trecho IN (${sqlList(streets)})`, 'cod_trecho,completo,bairro');
        streets.forEach((id) => streetCache.set(id, null));
        rows.forEach((row) => streetCache.set(Number(row.cod_trecho), { street: cleanText(row.completo), suburb: cleanText(row.bairro) }));
      }
      wanted.forEach((code) => {
        const rows = doors.filter((row) => String(row.clnp).trim() === code);
        if (!rows.length) {
          addressCache.set(code, null);
          return;
        }
        const row = pickDoor(rows);
        const street = streetCache.get(Number(row.cod_trecho)) || {};
        const number = cleanText(row.np);
        const name = cleanText(row.nome_grupo);
        addressCache.set(code, {
          street: street.street || null,
          suburb: street.suburb || null,
          number: number && Number(number) > 0 ? number : null,
          postcode: formatPostcode(row.cep),
          levels: Number(row.num_pavimentos) > 0 ? Number(row.num_pavimentos) : null,
          name: name && !CONFIG.junkNames.test(name) ? name : null,
        });
      });
    } catch (err) {
      console.warn('[building-picker] address lookup failed', err);
    }
  }

  /** @returns {any | null} */
  function addressOf(item) {
    const code = clnpOf(item);
    return (code && addressCache.get(code)) || null;
  }

  /** The record of the first footprint in the list that has one. */
  function addressFor(items) {
    for (const item of items) {
      const record = addressOf(item);
      if (record) return record;
    }
    return null;
  }

  const FILL_KEYS = ['addr:street', 'addr:housenumber', 'addr:suburb', 'addr:city', 'addr:state', 'addr:postcode', 'building:levels', 'name'];

  /** @returns {Record<string, string>} */
  function addressTags(record, fields = CONFIG.addressFields) {
    const tags = {};
    if (!record) return tags;
    if (fields.street && record.street) tags['addr:street'] = record.street;
    if (fields.number && record.number) tags['addr:housenumber'] = record.number;
    if (fields.suburb && record.suburb) tags['addr:suburb'] = record.suburb;
    if (fields.city) {
      tags['addr:city'] = CONFIG.city;
      if (CONFIG.state) tags['addr:state'] = CONFIG.state;
    }
    if (fields.postcode && record.postcode) tags['addr:postcode'] = record.postcode;
    if (fields.levels && record.levels) tags['building:levels'] = String(record.levels);
    if (fields.name && record.name) tags.name = record.name;
    return tags;
  }

  /** Adds the wanted tags the building does not have yet. A different value already there is kept. */
  function fillMissing(tags, wanted) {
    const out = { ...tags };
    const set = [];
    const kept = [];
    FILL_KEYS.forEach((key) => {
      if (!wanted[key]) return;
      if (!out[key]) {
        out[key] = wanted[key];
        set.push(key);
      } else if (out[key] !== wanted[key]) {
        kept.push(key);
      }
    });
    if (wanted.source) {
      const merged = mergeSource(out.source, wanted.source);
      if (merged !== (out.source || '')) {
        out.source = merged;
        set.push('source');
      }
    }
    return { tags: out, set, kept };
  }

  /** Sets the address tags of a building that is already mapped, leaving its shape alone. */
  function applyTagsOnly(ctx, wayId, wanted) {
    const result = { set: [], kept: [] };
    if (!Object.keys(wanted).length) return result;
    ctx.perform((g) => {
      const way = g.entity(wayId);
      const filled = fillMissing(way.tags, wanted);
      result.set = filled.set;
      result.kept = filled.kept;
      return filled.set.length ? g.replace(way.update({ tags: filled.tags })) : g;
    }, 'Set address from Rio cadastre');
    return result;
  }

  function tagsOnlyText(result) {
    if (!result.set.length) return result.kept.length ? `Nothing to add, it already has ${result.kept.join(', ')}.` : 'Nothing to add.';
    return `Set ${result.set.join(', ')}${result.kept.length ? `. Kept the existing ${result.kept.join(', ')}` : ''}.`;
  }

  /**
   * @param {number[]} loc
   * @param {number} radiusMeters
   * @returns {Promise<any[]>}
   */
  async function fetchCandidates(loc, radiusMeters) {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: JSON.stringify({ x: loc[0], y: loc[1], spatialReference: { wkid: 4326 } }),
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      distance: String(radiusMeters),
      units: 'esriSRUnit_Meter',
      outFields: `FID,COD_LOTE,CLNP,${CONFIG.heightProperty},${CONFIG.typeProperty}`,
      outSR: '4326',
      returnGeometry: 'true',
      f: 'geojson',
    });
    const response = await fetch(`${CONFIG.serviceUrl}?${params.toString()}`);
    if (!response.ok) throw new Error(`Service answered ${response.status}`);
    const data = await response.json();
    const features = Array.isArray(data.features) ? data.features : [];

    const candidates = features
      .filter((f) => f.geometry && /Polygon/.test(f.geometry.type))
      .map((feature) => {
        const ring = outerRing(feature.geometry);
        const props = feature.properties || {};
        return {
          key: String(feature.id ?? JSON.stringify(ring[0])),
          props,
          ring,
          bounds: ringBounds(ring),
          area: ringArea(ring),
          code: typeCode(props),
          distance: 0,
        };
      });

    return rankCandidates(candidates, loc);
  }

  /**
   * The footprints near a point. When the point lies in a base that reaches beyond the search
   * radius (a large condominium), the pieces standing on that base are fetched too, since a
   * tower can be farther from the click than the radius.
   */
  async function fetchCandidatesWide(loc) {
    const list = await fetchCandidates(loc, CONFIG.maxRadiusMeters);
    const holders = list.filter((c) => c.distance <= 0.05 && CONFIG.baseCodes.includes(c.code));
    const seen = new Set(list.map((c) => c.key));
    const extra = [];
    for (const holder of holders) {
      const [minX, minY, maxX, maxY] = holder.bounds;
      const corners = [[minX, minY], [minX, maxY], [maxX, minY], [maxX, maxY]];
      if (Math.max(...corners.map((corner) => distanceMeters(loc, corner))) <= CONFIG.maxRadiusMeters) continue;
      const center = [(minX + maxX) / 2, (minY + maxY) / 2];
      const radius = Math.max(...corners.map((corner) => distanceMeters(center, corner))) + 2;
      if (radius > CONFIG.maxWidenMeters) continue;
      const more = await fetchCandidates(center, radius);
      more.forEach((c) => {
        if (seen.has(c.key) || CONFIG.baseCodes.includes(c.code)) return;
        if (interiorShare(c, holder) < 0.3 && shareInside(c, holder) < 0.5) return;
        seen.add(c.key);
        extra.push(c);
      });
    }
    return extra.length ? rankCandidates([...list, ...extra], loc) : list;
  }

  /** Recomputes distances to a point and sorts the nearest, highest priority first. */
  function rankCandidates(candidates, loc) {
    return candidates
      .map((c) => ({ ...c, distance: ringContains(c.ring, loc) ? 0 : distanceToRing(c.ring, loc) }))
      .sort(
        (a, b) =>
          a.distance - b.distance || priorityOf(a.code) - priorityOf(b.code) || b.area - a.area,
      );
  }

  function shareInside(inner, outer) {
    const open = inner.ring.slice(0, -1);
    if (!open.length) return 0;
    const edgeToleranceMeters = 0.3;
    const inside = open.filter(
      (p) => ringContains(outer.ring, p) || distanceToRing(outer.ring, p) < edgeToleranceMeters,
    );
    return inside.length / open.length;
  }

  /** Share of interior sample points of inner that fall inside outer. */
  function interiorShare(inner, outer) {
    const open = inner.ring.slice(0, -1);
    if (!open.length) return 0;
    const cx = open.reduce((sum, p) => sum + p[0], 0) / open.length;
    const cy = open.reduce((sum, p) => sum + p[1], 0) / open.length;
    const samples = [[cx, cy], ...open.map((p) => [p[0] + (cx - p[0]) * 0.2, p[1] + (cy - p[1]) * 0.2])]
      .filter((p) => ringContains(inner.ring, p));
    if (!samples.length) return 0;
    return samples.filter((p) => ringContains(outer.ring, p)).length / samples.length;
  }

  function heightOf(candidate) {
    const raw = Number(candidate.props[CONFIG.heightProperty]);
    return Number.isFinite(raw) ? raw : 0;
  }

  /**
   * A low, large footprint that holds much taller and smaller footprints is
   * a base or lot outline, not the building itself.
   */
  function isBase(candidate, candidates) {
    const [minGain, minAreaRatio, minBodies] = CONFIG.baseDetection;
    const taller = candidates.filter(
      (other) =>
        other.key !== candidate.key &&
        shareInside(other, candidate) >= 0.8 &&
        heightOf(other) >= heightOf(candidate) + minGain &&
        candidate.area >= other.area * minAreaRatio,
    );
    const separate = taller.filter(
      (one) =>
        !candidates.some(
          (other) =>
            other.key !== candidate.key &&
            other.key !== one.key &&
            heightOf(other) < heightOf(one) - 0.05 &&
            shareInside(one, other) >= 0.8,
        ),
    );
    if (separate.length >= minBodies) return true;
    // A single much taller body that stands on a low footprint several times its size
    // is a tower on a podium or roof, so the low footprint is not the building either.
    return (
      separate.length >= 1 &&
      separate.every((one) => candidate.area >= one.area * CONFIG.singleBodyAreaRatio)
    );
  }

  /**
   * For each footprint that is not a body, the body it stands on: the one it lies in most, the
   * smaller on a tie, or the one within the attach distance of its edge.
   * @returns {Map<string, any>} part key to body
   */
  function ownersOf(bodies, items) {
    const owner = new Map();
    items
      .filter((item) => !bodies.some((body) => body.key === item.key))
      .forEach((part) => {
        let best = null;
        let score = 0;
        bodies.forEach((body) => {
          const share = Math.max(interiorShare(part, body), shareInside(part, body) * 0.9);
          // On a tie the smaller body is the one the part stands on.
          if (share > score || (share === score && best && body.area < best.area)) {
            score = share;
            best = body;
          }
        });
        if (!best || score < 0.3) {
          const near = part.ring.slice(0, -1);
          const closest = bodies
            .map((body) => ({ body, gap: Math.min(...near.map((p) => distanceToRing(body.ring, p))) }))
            .sort((a, b) => a.gap - b.gap)[0];
          if (closest && closest.gap <= CONFIG.attachMeters) best = closest.body;
        }
        if (best) owner.set(part.key, best);
      });
    return owner;
  }

  /**
   * A low base with towers or other bodies standing on it is one building. Clicking the base or
   * any of the pieces on it gives the base and everything on it that is mapped by default.
   * @returns {{ primary: any, tiers: any[] } | null}
   */
  function baseFamily(footprint, candidates) {
    const bodies = candidates.filter((c) => CONFIG.baseCodes.includes(c.code));
    if (!bodies.length) return null;
    const rest = candidates.filter((c) => !bodies.some((body) => body.key === c.key));
    const owner = ownersOf(bodies, rest);
    const base = bodies.find((body) => body.key === footprint.key) || owner.get(footprint.key);
    if (!base || !isBase(base, candidates)) return null;
    const tiers = rest.filter((c) => owner.get(c.key) && owner.get(c.key).key === base.key && partUse(c.code) === 'default');
    return tiers.length ? { primary: base, tiers } : null;
  }

  function choosePrimary(pool, all) {
    const picked = pool.find((c) => !isBase(c, all)) || pool[0];
    const family = CONFIG.skipBases && picked ? baseFamily(picked, all) : null;
    return family ? family.primary : picked;
  }

  function overlappingParts(primary, candidates) {
    if (CONFIG.skipBases) {
      const family = baseFamily(primary, candidates);
      if (family && family.primary.key === primary.key) return family.tiers;
    }
    if (CONFIG.skipBases && isBase(primary, candidates)) return [];
    return candidates.filter(
      (c) =>
        c.key !== primary.key &&
        boundsOverlap(c.bounds, primary.bounds) &&
        (interiorShare(c, primary) >= 0.5 || interiorShare(primary, c) >= 0.5) &&
        !(CONFIG.skipBases && isBase(c, candidates)),
    );
  }

  // Editing helpers.

  /**
   * @param {number[][]} ring
   * @returns {number[][]}
   */
  function openRing(ring) {
    const rounded = ring.map(([lon, lat]) => [
      Number(lon.toFixed(CONFIG.precision)),
      Number(lat.toFixed(CONFIG.precision)),
    ]);
    const first = rounded[0];
    const last = rounded[rounded.length - 1];
    return first[0] === last[0] && first[1] === last[1] ? rounded.slice(0, -1) : rounded;
  }

  /**
   * Points that lie inside the footprint, used to look for an existing building
   * even when the click itself landed just outside it.
   * @param {any} candidate
   * @param {number[]} loc
   * @returns {number[][]}
   */
  function representativePoints(candidate, loc) {
    const open = candidate.ring.slice(0, -1);
    if (!open.length) return [];
    const cx = open.reduce((sum, p) => sum + p[0], 0) / open.length;
    const cy = open.reduce((sum, p) => sum + p[1], 0) / open.length;
    const inward = open.map((p) => [p[0] + (cx - p[0]) * 0.2, p[1] + (cy - p[1]) * 0.2]);
    return [loc, [cx, cy], ...inward]
      .filter((p) => ringContains(candidate.ring, p))
      .slice(0, 12);
  }

  /**
   * @param {any} ctx
   * @param {number[] | number[][]} target One point, or a list of points tried in order.
   * @param {(tags: Record<string, string>) => boolean} predicate
   * @returns {{ way: any, ring: number[][] } | null}
   */
  function findExistingWay(ctx, target, predicate, ringTest) {
    const iD = (ctx && ctx.lib) || window.iD;
    const points = typeof target[0] === 'number' ? [target] : target;
    const graph = ctx.graph();
    const pad = 0.000001;
    for (const point of points) {
      const extent = new iD.geoExtent(
        [point[0] - pad, point[1] - pad],
        [point[0] + pad, point[1] + pad],
      );
      const ways = ctx
        .history()
        .intersects(extent)
        .filter((e) => e.type === 'way' && e.tags && e.isClosed() && predicate(e.tags));
      for (const way of ways) {
        try {
          const ring = graph.childNodes(way).map((n) => n.loc);
          if (ring.length >= 4 && ringContains(ring, point) && (!ringTest || ringTest(ring))) {
            return { way, ring };
          }
        } catch (err) {
          console.warn('[building-picker] skipped way with missing nodes', way.id);
        }
      }
    }
    return null;
  }

  /** A building mapped as a multipolygon relation with one outer way, found by a point inside its outer ring. */
  function findExistingRelation(ctx, target) {
    const iD = (ctx && ctx.lib) || window.iD;
    const points = typeof target[0] === 'number' ? [target] : target;
    const graph = ctx.graph();
    const pad = 0.000001;
    for (const point of points) {
      const extent = new iD.geoExtent([point[0] - pad, point[1] - pad], [point[0] + pad, point[1] + pad]);
      const relations = ctx
        .history()
        .intersects(extent)
        .filter((e) => e.type === 'relation' && e.tags && e.tags.type === 'multipolygon' && e.tags.building && e.tags.building !== 'no');
      for (const relation of relations) {
        const outers = (relation.members || []).filter((m) => m.type === 'way' && m.role === 'outer');
        if (outers.length !== 1) continue;
        const way = graph.hasEntity(outers[0].id);
        if (!way || !way.isClosed()) continue;
        try {
          const ring = graph.childNodes(way).map((n) => n.loc);
          if (ring.length >= 4 && ringContains(ring, point)) return { way, ring, relation };
        } catch (err) {
          console.warn('[building-picker] skipped relation with missing nodes', relation.id);
        }
      }
    }
    return null;
  }

  function findExistingBuilding(ctx, target) {
    return findExistingWay(ctx, target, (tags) => Boolean(tags.building) && tags.building !== 'no');
  }

  /**
   * Overlapping footprints that are not yet mapped as a building part in the edit.
   * @param {any} ctx
   * @param {any} primary
   * @param {any[]} candidates
   * @returns {any[]}
   */
  function pendingParts(ctx, primary, candidates) {
    return overlappingParts(primary, candidates).filter((part) => !isMappedPart(ctx, part));
  }

  function segmentMeters(point, a, b) {
    return segmentDistance([0, 0], toLocal(point, a), toLocal(point, b));
  }

  /**
   * Resolves new vertices against nodes and edges of buildings already in the edit,
   * so coincident vertices become one node and touching buildings stay connected.
   * @param {any} ctx
   * @param {number[][][]} rings
   * @param {{ exclude?: string[], include?: string[] }} [options]
   */
  function createSnapper(ctx, rings, options) {
    const iD = (ctx && ctx.lib) || window.iD;
    const opts = options || {};
    const skip = new Set(opts.exclude || []);
    const graph = ctx.graph();
    const points = rings.flat();
    const pad = 0.00003;
    const lons = points.map((point) => point[0]);
    const lats = points.map((point) => point[1]);
    const extent = new iD.geoExtent(
      [Math.min(...lons) - pad, Math.min(...lats) - pad],
      [Math.max(...lons) + pad, Math.max(...lats) + pad],
    );
    const found = new Map();
    ctx.history().intersects(extent).forEach((entity) => {
      if (entity.type === 'way') found.set(entity.id, entity);
    });
    (opts.include || []).forEach((id) => {
      const way = graph.hasEntity(id);
      if (way) found.set(id, way);
    });

    const nodes = new Map();
    const segments = [];
    found.forEach((way) => {
      if (skip.has(way.id) || !way.tags || !(way.tags.building || way.tags['building:part'])) return;
      const ids = way.nodes || [];
      ids.forEach((id) => {
        const node = graph.hasEntity(id);
        if (node) nodes.set(id, node.loc);
      });
      for (let i = 0; i < ids.length - 1; i++) {
        const a = nodes.get(ids[i]);
        const b = nodes.get(ids[i + 1]);
        if (a && b) segments.push({ wayId: way.id, a, b });
      }
    });

    const created = [];
    const inserts = [];

    function resolve(loc) {
      for (const [id, at] of nodes) {
        if (distanceMeters(at, loc) < CONFIG.snapMeters) return id;
      }
      for (const item of created) {
        if (distanceMeters(item.loc, loc) < CONFIG.snapMeters) return item.node.id;
      }
      const node = new iD.osmNode({ loc });
      created.push({ node, loc });
      const wayIds = [
        ...new Set(
          segments.filter((s) => segmentMeters(loc, s.a, s.b) < CONFIG.snapEdgeMeters).map((s) => s.wayId),
        ),
      ];
      if (wayIds.length) inserts.push({ loc, id: node.id, wayIds });
      return node.id;
    }

    function insertAction(item) {
      return function (g) {
        item.wayIds.forEach((wayId) => {
          const way = g.hasEntity(wayId);
          if (!way || way.nodes.includes(item.id)) return;
          let best = -1;
          let bestDistance = Infinity;
          for (let i = 0; i < way.nodes.length - 1; i++) {
            const a = g.hasEntity(way.nodes[i]);
            const b = g.hasEntity(way.nodes[i + 1]);
            if (!a || !b) continue;
            const distance = segmentMeters(item.loc, a.loc, b.loc);
            if (distance < bestDistance) {
              bestDistance = distance;
              best = i;
            }
          }
          if (best < 0 || bestDistance >= CONFIG.snapEdgeMeters * 2) return;
          const list = way.nodes.slice();
          list.splice(best + 1, 0, item.id);
          g = g.replace(way.update({ nodes: list }));
        });
        return g;
      };
    }

    return {
      resolve,
      nodeActions: () => created.map((item) => iD.actionAddEntity(item.node)),
      insertActions: () => inserts.map(insertAction),
    };
  }

  /** Node ids for a ring, without repeats, or null when fewer than three remain. */
  function ringNodeIds(snapper, ring) {
    const ids = [];
    openRing(ring).forEach((loc) => {
      const id = snapper.resolve(loc);
      if (ids[ids.length - 1] !== id) ids.push(id);
    });
    if (ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
    return ids.length >= 3 ? ids : null;
  }

  /**
   * @param {any} ctx
   * @param {any} candidate
   * @param {Record<string, string>} tags
   * @param {any} [shared] A snapper shared by several ways. The caller then adds its node and insert actions.
   */
  function newBuildingActions(ctx, candidate, tags, shared) {
    const iD = (ctx && ctx.lib) || window.iD;
    const snapper = shared || createSnapper(ctx, [candidate.ring]);
    const ids = ringNodeIds(snapper, candidate.ring);
    if (!ids) return null;
    const way = new iD.osmWay({ nodes: ids.concat(ids[0]), tags });
    return {
      actions: shared
        ? [iD.actionAddEntity(way)]
        : [...snapper.nodeActions(), iD.actionAddEntity(way), ...snapper.insertActions()],
      wayId: way.id,
    };
  }

  /**
   * Replaces the outline of an existing way while keeping its id, tags and nodes
   * that already match the new outline, so shared vertices stay connected.
   * @param {any} ctx
   * @param {any} existing
   * @param {any} candidate
   * @param {boolean} [skipHeight]
   * @param {any} [shared]
   * @returns {Function | null}
   */
  function replaceGeometryAction(ctx, existing, candidate, skipHeight, shared, ignore = []) {
    const open = openRing(candidate.ring);
    if (open.length < 3) return null;

    const graph = ctx.graph();
    const snapper = shared || createSnapper(ctx, [candidate.ring], { exclude: [existing.id, ...ignore] });
    const oldNodes = [];
    const seen = new Set();
    graph.childNodes(existing).forEach((node) => {
      if (!seen.has(node.id)) {
        seen.add(node.id);
        oldNodes.push(node);
      }
    });

    const reused = new Set();
    const moves = new Map();
    const nodeIds = [];
    open.forEach((loc) => {
      const match = oldNodes.find(
        (node) => !reused.has(node.id) && distanceMeters(node.loc, loc) < CONFIG.reuseNodeMeters,
      );
      let id;
      if (match) {
        reused.add(match.id);
        id = match.id;
        if (!match.hasInterestingTags() && distanceMeters(match.loc, loc) > 0.01) moves.set(match.id, loc);
      } else {
        id = snapper.resolve(loc);
      }
      if (nodeIds[nodeIds.length - 1] !== id) nodeIds.push(id);
    });
    if (nodeIds.length > 1 && nodeIds[0] === nodeIds[nodeIds.length - 1]) nodeIds.pop();
    if (nodeIds.length < 3) return null;

    const height = heightValue(candidate.props);

    return function (g) {
      if (!shared) snapper.nodeActions().forEach((action) => (g = action(g)));
      moves.forEach((loc, id) => {
        const node = g.hasEntity(id);
        if (node) g = g.replace(node.move(loc));
      });
      let way = g.entity(existing.id);
      const tags = { ...way.tags };
      if (height && !tags.height && !skipHeight) tags.height = height;
      const fill = candidate.fill ? fillMissing(tags, candidate.fill).tags : tags;
      g = g.replace(way.update({ nodes: nodeIds.concat(nodeIds[0]), tags: fill }));
      if (!shared) snapper.insertActions().forEach((action) => (g = action(g)));
      oldNodes.forEach((node) => {
        if (nodeIds.includes(node.id)) return;
        const current = g.hasEntity(node.id);
        if (
          current &&
          g.parentWays(current).length === 0 &&
          g.parentRelations(current).length === 0 &&
          !current.hasInterestingTags()
        ) {
          g = g.remove(current);
        }
      });
      return g;
    };
  }

  function metersPerPixel(ctx, x, y) {
    const a = ctx.projection.invert([x, y]);
    const b = ctx.projection.invert([x + 1, y]);
    return distanceMeters(a, b);
  }

  // Event handling.

  function mapNodeOf(ctx) {
    return ctx.mapNode();
  }

  /** True when the event target is the map. Rapid can put events on the wrapper div instead of the canvas. */
  function overMap(ctx, target) {
    if (!(target instanceof Node)) return false;
    const mapNode = mapNodeOf(ctx);
    if (mapNode && mapNode.contains(target)) return true;
    const wrapper = target instanceof Element ? target.closest('.main-map') : null;
    return Boolean(wrapper);
  }

  function shouldHandle(ctx, event) {
    return Boolean(event[CONFIG.modifierKey] && event.button === 0 && overMap(ctx, event.target));
  }

  function swallow(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  /** Alt + right button on the map: opens the list of footprints to choose from. */
  function isChoiceGesture(ctx, event) {
    return Boolean(event[CONFIG.modifierKey] && event.button === 2 && overMap(ctx, event.target));
  }

  function onPointerPhase(event) {
    const ctx = getContext();
    if (ctx && (shouldHandle(ctx, event) || isChoiceGesture(ctx, event))) swallow(event);
  }

  function describe(candidate) {
    const height = heightValue(candidate.props);
    const label = String(candidate.props[CONFIG.typeProperty] || candidate.code || 'part');
    return height ? `${label}, ${height} m` : label;
  }

  function roundedHeight(candidate) {
    return Math.round(heightOf(candidate) * 10) / 10;
  }

  /** The tallest footprint lower than this one that it sits on top of, if any. */
  function supportOf(candidate, cluster) {
    let best = null;
    cluster.forEach((other) => {
      if (other.key === candidate.key) return;
      if (heightOf(other) >= heightOf(candidate) - 0.05) return;
      const below = shareInside(candidate, other) >= 0.8 || interiorShare(candidate, other) >= 0.5;
      if (below && (!best || heightOf(other) > heightOf(best))) best = other;
    });
    return best;
  }

  function partTags(candidate, cluster) {
    const tags = buildTags(candidate.props, true);
    const support = supportOf(candidate, cluster);
    if (support && heightOf(support) >= 0.5) tags.min_height = String(roundedHeight(support));
    return tags;
  }

  /** The building parts mapped inside an existing building outline. */
  function partsInside(ctx, outline) {
    const graph = ctx.graph();
    const iD = (ctx && ctx.lib) || window.iD;
    const ring = graph.childNodes(outline).map((node) => node.loc);
    const bounds = ringBounds(ring);
    const extent = new iD.geoExtent([bounds[0], bounds[1]], [bounds[2], bounds[3]]);
    return ctx.history().intersects(extent).filter((entity) => {
      if (entity.type !== 'way' || entity.id === outline.id || !entity.tags || !entity.tags['building:part']) return false;
      try {
        const partRing = graph.childNodes(entity).map((node) => node.loc);
        return partRing.length >= 4 && insideRing({ ring: partRing }, ring);
      } catch (error) {
        return false;
      }
    });
  }

  function isMappedPart(ctx, candidate) {
    return Boolean(
      findExistingWay(
        ctx,
        representativePoints(candidate, candidate.ring[0]),
        (tags) => Boolean(tags['building:part']),
        (ring) => {
          const ratio = candidate.area / ringArea(ring);
          return ratio >= 0.5 && ratio <= 2;
        },
      ),
    );
  }

  function raiseOutlineHeight(wayId, top) {
    return function (g) {
      const way = g.hasEntity(wayId);
      if (!way) return g;
      const current = Number(way.tags.height);
      if (Number.isFinite(current) && current >= top) return g;
      const height = String(Math.round(top * 10) / 10);
      return g.replace(way.update({ tags: { ...way.tags, height } }));
    };
  }

  /** Tags for a footprint that becomes the building outline, never a part. */
  function outlineTags(props, fill) {
    const typed = CONFIG.typeTags[typeCode(props)];
    const tags = { ...(typed && typed.building ? typed : CONFIG.baseTags) };
    const height = heightValue(props);
    if (height) tags.height = height;
    if (CONFIG.sourceTag) tags.source = CONFIG.sourceTag;
    return { ...tags, ...(fill || {}) };
  }

  function insideRing(candidate, ring) {
    const outer = { ring };
    return shareInside(candidate, outer) >= 0.8 || interiorShare(candidate, outer) >= 0.5;
  }

  /**
   * What a click on this footprint does with the buildings already in the edit.
   * update: an existing outline has the same shape. container: the footprint lies
   * inside a bigger building and becomes a part of it. create: a new building.
   */
  function classify(ctx, loc, primary, forceNew, withRelations = false) {
    if (forceNew) return { kind: 'create' };
    const points = representativePoints(primary, loc);
    const found = findExistingBuilding(ctx, points) || (withRelations ? findExistingRelation(ctx, points) : null);
    if (!found) return { kind: 'create' };
    const result = classifyFound(primary, found);
    return found.relation && result.outline ? { ...result, relation: found.relation } : result;
  }

  function classifyFound(primary, found) {
    // A building that only touches the footprint at a corner is another building.
    const existing = { ring: found.ring };
    if (!insideRing(primary, found.ring) && !insideRing(existing, primary.ring)) return { kind: 'create' };
    const ratio = primary.area / ringArea(found.ring);
    if (ratio >= 0.8 && ratio <= 1.25) return { kind: 'update', outline: found.way };
    if (ratio < 0.8 && insideRing(primary, found.ring)) {
      return { kind: 'container', outline: found.way, ring: found.ring };
    }
    // A much smaller building inside the footprint is another building: this one is new.
    if (ratio > 3 && insideRing({ ring: found.ring }, primary.ring)) return { kind: 'create', inside: found.way };
    return { kind: 'conflict', outline: found.way };
  }

  function hasPartsInside(ctx, outline, ring) {
    const iD = (ctx && ctx.lib) || window.iD;
    const graph = ctx.graph();
    const bounds = ringBounds(ring);
    const extent = new iD.geoExtent([bounds[0], bounds[1]], [bounds[2], bounds[3]]);
    return ctx.history().intersects(extent).some((entity) => {
      if (entity.type !== 'way' || !entity.tags || !entity.tags['building:part']) return false;
      try {
        const partRing = graph.childNodes(entity).map((node) => node.loc);
        // Only a part that covers most of the outline counts as its ground part;
        // small towers already mapped inside it do not.
        return (
          partRing.length >= 4 &&
          !entity.tags.min_height &&
          insideRing({ ring: partRing }, ring) &&
          ringArea(partRing) >= 0.5 * ringArea(ring)
        );
      } catch (err) {
        return false;
      }
    });
  }

  /**
   * Adds footprints as building:part ways of an outline already in the edit, in one
   * action. Vertices are snapped to nodes and edges that exist, so nothing is duplicated.
   */
  function addPartsTo(ctx, outlineId, items, tagsFor, groundTags, top) {
    const iD = (ctx && ctx.lib) || window.iD;
    const outline = ctx.graph().entity(outlineId);
    const rings = items.length
      ? items.map((item) => item.ring)
      : [ctx.graph().childNodes(outline).map((node) => node.loc)];
    const snapper = createSnapper(ctx, rings, { include: [outlineId] });
    const wayActions = [];
    const described = [];
    let ground = null;
    if (groundTags) {
      ground = new iD.osmWay({ nodes: outline.nodes.slice(), tags: groundTags });
      wayActions.push(iD.actionAddEntity(ground));
      described.push('ground');
    }
    items.forEach((item) => {
      const built = newBuildingActions(ctx, item, tagsFor(item), snapper);
      if (!built) return;
      wayActions.push(...built.actions);
      described.push(describe(item));
    });
    if (!wayActions.length) return null;
    const actions = [...snapper.nodeActions(), ...wayActions, ...snapper.insertActions()];
    if (ground) {
      // Nodes inserted into the outline by edge snapping must be on the ground part too.
      actions.push((g) => {
        const current = g.hasEntity(outlineId);
        const part = g.hasEntity(ground.id);
        return current && part ? g.replace(part.update({ nodes: current.nodes.slice() })) : g;
      });
    }
    if (CONFIG.outlineHeight === 'max' && top > 0) actions.push(raiseOutlineHeight(outlineId, top));
    return { actions, described };
  }

  /** The footprint becomes a part of the bigger building it lies inside. */
  function addToContainer(ctx, plan, primary, tiers, candidates) {
    const outline = ctx.graph().entity(plan.outline.id);
    const ring = plan.ring;
    const pool = candidates.filter((c) => insideRing(c, ring));
    const outlineHeight = Number(outline.tags.height);
    const tagsFor = (item) => {
      const tags = partTags(item, pool);
      if (
        !tags.min_height &&
        Number.isFinite(outlineHeight) &&
        outlineHeight >= 0.5 &&
        heightOf(item) > outlineHeight + 0.05
      ) {
        tags.min_height = String(Math.round(outlineHeight * 10) / 10);
      }
      return tags;
    };
    const items = [primary, ...tiers].filter((item) => !isMappedPart(ctx, item));
    if (!items.length) {
      toast('This footprint and the ones on it are already mapped as parts.');
      return;
    }
    const ground =
      !hasPartsInside(ctx, outline, ring) && Number.isFinite(outlineHeight)
        ? withSource({ 'building:part': 'yes', height: String(outline.tags.height) })
        : !hasPartsInside(ctx, outline, ring)
          ? withSource({ 'building:part': 'yes' })
          : null;
    const top = Math.max(...items.map(heightOf));
    const result = addPartsTo(ctx, outline.id, items, tagsFor, ground, top);
    if (!result) {
      toast('Footprint has too few points.');
      return;
    }
    ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
    ctx.select([outline.id]);
    toast(`Added ${items.length} part(s) to the building here: ${items.map(describe).join('; ')}`);
  }

  /** Adds or updates the outline from the footprint, then the tiers on it as parts. */
  function addFootprint(ctx, loc, primary, candidates, forceNew, tiersOverride = null, replace = false, single = false) {
    let plan = classify(ctx, loc, primary, forceNew);
    // One building without parts: the existing outline, if any, takes this footprint.
    if (single && plan.outline) plan = { kind: 'update', outline: plan.outline };
    // Picked on purpose to replace: the existing outline takes the shape of the footprint.
    if (replace && plan.outline && plan.kind !== 'update') plan = { kind: 'update', outline: plan.outline };
    // A set picked on purpose from the menu is added even when its size differs.
    if (plan.kind === 'conflict' && tiersOverride) plan = { kind: 'create' };
    if (plan.kind === 'conflict') {
      toast(
        'An existing building here differs a lot in size from the footprint. Nothing changed. ' +
          'Use Alt+Ctrl+click to create a new one.',
      );
      return;
    }
    const tiers = tiersOverride || overlappingParts(primary, candidates);
    const tallest = Math.max(...[primary, ...tiers].map(heightOf));
    const fill = addressTags(addressFor([primary, ...tiers]));
    if (CONFIG.sourceTag) fill.source = CONFIG.sourceTag;
    if (plan.kind === 'container') {
      addToContainer(ctx, plan, primary, tiers, candidates);
      return;
    }

    let outlineId;
    let removed = 0;
    if (plan.kind === 'update') {
      // A building replaced on purpose also loses the parts it had. The outline must not
      // reuse their nodes, and they are deleted after it, so no node it uses is removed.
      const iD = (ctx && ctx.lib) || window.iD;
      const old = replace || single ? partsInside(ctx, plan.outline) : [];
      const action = replaceGeometryAction(ctx, plan.outline, { ...primary, fill }, false, null, old.map((part) => part.id));
      if (!action) {
        toast('Footprint has too few points.');
        return;
      }
      removed = old.length;
      ctx.perform(
        action,
        ...old.map((part) => iD.actionDeleteWay(part.id)),
        'Update building outline from Rio buildings service',
      );
      outlineId = plan.outline.id;
    } else {
      const built = newBuildingActions(ctx, primary, outlineTags(primary.props, fill));
      if (!built) {
        toast('Footprint has too few points.');
        return;
      }
      ctx.perform(...built.actions, 'Add building from Rio buildings service');
      outlineId = built.wayId;
    }
    ctx.select([outlineId]);

    if (single) {
      const way = ctx.graph().entity(outlineId);
      const height = tallest >= CONFIG.minHeight ? String(Math.round(tallest * 10) / 10) : null;
      if (height && way.tags.height !== height) {
        ctx.perform((g) => g.replace(g.entity(outlineId).update({ tags: { ...g.entity(outlineId).tags, height } })), 'Set building height from Rio buildings service');
      }
      toast(
        `${plan.kind === 'update' ? 'Updated the existing building' : 'Building added'} as a single building` +
          `${height ? `, ${height} m` : ''}${removed ? `, removed ${removed} part(s)` : ''}.`,
      );
      return;
    }

    const cluster = [primary, ...tiers];
    const todo = tiers.filter((tier) => !isMappedPart(ctx, tier));
    const needGround = tiers.length > 0 && !isMappedPart(ctx, primary);
    const verb =
      plan.kind === 'update'
        ? `Updated the existing building outline${removed ? ` and removed ${removed} part(s)` : ''}`
        : `Building added (${describe(primary)})`;
    if (!todo.length && !needGround) {
      toast(`${verb}.`);
      return;
    }
    const outline = ctx.graph().entity(outlineId);
    const groundTags = needGround ? partTags(primary, cluster) : null;
    const top = Math.max(...cluster.map(heightOf));
    const result = addPartsTo(ctx, outlineId, todo, (item) => partTags(item, cluster), groundTags, top);
    if (!result) {
      toast(`${verb}.`);
      return;
    }
    ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
    ctx.select([outline.id]);
    toast(`${verb} with ${result.described.length} part(s).`);
  }

  /**
   * Two rings on the same set of vertices: vertices of one that lie on an edge of the
   * other become vertices of that edge, and vertices within tolerance become one.
   * @param {number[][]} firstRing
   * @param {number[][]} secondRing
   */
  function alignRings(firstRing, secondRing) {
    const tolerance = 0.1;
    const origin = firstRing[0];
    const xy = (p) => toLocal(origin, p);
    const counterClockwise = (ring) => {
      const local = ring.map(xy);
      let sum = 0;
      for (let i = 0, j = local.length - 1; i < local.length; j = i++) {
        sum += local[j][0] * local[i][1] - local[i][0] * local[j][1];
      }
      return sum < 0 ? ring.slice().reverse() : ring;
    };
    const first = counterClockwise(openRing(firstRing));
    const second = counterClockwise(openRing(secondRing));
    if (first.length < 3 || second.length < 3) return null;
    const withInserts = (ring, others) => {
      const out = [];
      ring.forEach((p, i) => {
        out.push(p);
        const q = ring[(i + 1) % ring.length];
        out.push(
          ...others
            .filter(
              (o) =>
                distanceMeters(o, p) > tolerance &&
                distanceMeters(o, q) > tolerance &&
                segmentDistance(xy(o), xy(p), xy(q)) < tolerance,
            )
            .sort((a, b) => distanceMeters(a, p) - distanceMeters(b, p)),
        );
      });
      return out;
    };
    const table = [];
    const idOf = (p) => {
      let index = table.findIndex((known) => distanceMeters(known, p) < tolerance);
      if (index < 0) index = table.push(p) - 1;
      return index;
    };
    const firstIds = withInserts(first, second).map(idOf);
    const secondIds = withInserts(second, first).map(idOf);
    const edgesOf = (ids) => ids.map((v, i) => [v, ids[(i + 1) % ids.length]]).filter(([u, v]) => u !== v);
    const keyOf = ([u, v]) => (u < v ? `${u}-${v}` : `${v}-${u}`);
    const firstEdges = edgesOf(firstIds);
    const secondEdges = edgesOf(secondIds);
    return {
      table,
      keyOf,
      first: { open: first, edges: firstEdges, keys: new Set(firstEdges.map(keyOf)) },
      second: { open: second, edges: secondEdges, keys: new Set(secondEdges.map(keyOf)) },
    };
  }

  /** The directed edges as one closed ring of vertices, or null when they make several rings. */
  function chainEdges(edges, table) {
    if (!edges.length) return null;
    const next = new Map();
    for (const [u, v] of edges) {
      if (next.has(u)) return null;
      next.set(u, v);
    }
    const ids = [edges[0][0]];
    for (let id = next.get(ids[0]); id !== undefined && id !== ids[0]; id = next.get(id)) {
      if (ids.length > edges.length) return null;
      ids.push(id);
    }
    return ids.length === edges.length && ids.length >= 3 ? ids.map((id) => table[id]) : null;
  }

  /**
   * The footprint without the part that stands against its edge, as one ring. The part
   * has to share a stretch of boundary with the footprint: a part in the middle would
   * leave a hole, and one across it would leave two pieces, so those return null.
   * @param {number[][]} baseRing
   * @param {number[][]} partRing
   * @returns {number[][] | null}
   */
  function ringDifference(baseRing, partRing) {
    const aligned = alignRings(baseRing, partRing);
    if (!aligned) return null;
    const { table, keyOf, first: base, second: part } = aligned;
    if (!base.edges.some((edge) => part.keys.has(keyOf(edge)))) return null;
    const innerPart = part.edges.filter((edge) => !base.keys.has(keyOf(edge)));
    const inside = innerPart.every(([u, v]) =>
      ringContains(base.open, [(table[u][0] + table[v][0]) / 2, (table[u][1] + table[v][1]) / 2]),
    );
    if (!inside) return null;
    const ring = chainEdges(
      [...base.edges.filter((edge) => !part.keys.has(keyOf(edge))), ...innerPart.map(([u, v]) => [v, u])],
      table,
    );
    const expected = ringArea(baseRing) - ringArea(partRing);
    return ring && Math.abs(ringArea(ring) - expected) <= 0.1 * ringArea(baseRing) ? ring : null;
  }

  /**
   * The outline around two footprints that share a wall. Footprints that overlap or only
   * touch at a point return null.
   * @param {number[][]} firstRing
   * @param {number[][]} secondRing
   * @returns {number[][] | null}
   */
  function ringUnion(firstRing, secondRing) {
    const aligned = alignRings(firstRing, secondRing);
    if (!aligned) return null;
    const { table, keyOf, first, second } = aligned;
    if (!first.edges.some((edge) => second.keys.has(keyOf(edge)))) return null;
    const ring = chainEdges(
      [
        ...first.edges.filter((edge) => !second.keys.has(keyOf(edge))),
        ...second.edges.filter((edge) => !first.keys.has(keyOf(edge))),
      ],
      table,
    );
    const expected = ringArea(firstRing) + ringArea(secondRing);
    return ring && Math.abs(ringArea(ring) - expected) <= 0.05 * expected ? ring : null;
  }

  /**
   * The outline around several footprints that share walls, with the empty space they
   * enclose (a courtyard) as holes. Walls shared by two footprints cancel, and what is left
   * of the edges makes the outer ring and the rings of the holes. Null when the footprints
   * overlap, are not all joined by a wall, or touch only at a point.
   * @param {{ring: number[][]}[]} items
   * @returns {{ring: number[][], holes: number[][][]} | null}
   */
  function unionShape(items) {
    if (items.length < 2) return null;
    const tolerance = 0.1;
    const origin = items[0].ring[0];
    const xy = (p) => toLocal(origin, p);
    const turn = (ring) => ring.reduce((sum, p, i) => {
      const a = xy(ring[(i + ring.length - 1) % ring.length]);
      const b = xy(p);
      return sum + a[0] * b[1] - b[0] * a[1];
    }, 0);
    const rings = items.map((item) => {
      const open = openRing(item.ring);
      return turn(open) < 0 ? open.slice().reverse() : open;
    });
    if (rings.some((ring) => ring.length < 3)) return null;
    const table = [];
    const idOf = (p) => {
      let index = table.findIndex((known) => distanceMeters(known, p) < tolerance);
      if (index < 0) index = table.push(p) - 1;
      return index;
    };
    const ids = rings.map((ring, which) => {
      const others = rings.filter((_, other) => other !== which).flat();
      const out = [];
      ring.forEach((p, i) => {
        out.push(p);
        const q = ring[(i + 1) % ring.length];
        out.push(
          ...others
            .filter(
              (o) =>
                distanceMeters(o, p) > tolerance &&
                distanceMeters(o, q) > tolerance &&
                segmentDistance(xy(o), xy(p), xy(q)) < tolerance,
            )
            .sort((a, b) => distanceMeters(a, p) - distanceMeters(b, p)),
        );
      });
      return out.map(idOf);
    });
    const keyOf = ([u, v]) => (u < v ? `${u}-${v}` : `${v}-${u}`);
    const byKey = new Map();
    ids.forEach((list, which) => {
      list
        .map((v, i) => [v, list[(i + 1) % list.length]])
        .filter(([u, v]) => u !== v)
        .forEach((edge) => {
          const key = keyOf(edge);
          byKey.set(key, [...(byKey.get(key) || []), { edge, which }]);
        });
    });
    const joined = new Map(items.map((_, i) => [i, i]));
    const find = (i) => (joined.get(i) === i ? i : find(joined.get(i)));
    const kept = [];
    for (const list of byKey.values()) {
      if (list.length === 1) kept.push(list[0].edge);
      else if (list.length === 2 && list[0].edge[0] === list[1].edge[1] && list[0].edge[1] === list[1].edge[0]) {
        joined.set(find(list[0].which), find(list[1].which));
      } else return null;
    }
    if (new Set(items.map((_, i) => find(i))).size !== 1) return null;
    const next = new Map();
    for (const [u, v] of kept) {
      if (next.has(u)) return null;
      next.set(u, v);
    }
    const loops = [];
    const seen = new Set();
    for (const [start] of next) {
      if (seen.has(start)) continue;
      const loop = [];
      let id = start;
      while (id !== undefined && !seen.has(id)) {
        seen.add(id);
        loop.push(id);
        id = next.get(id);
      }
      if (id !== start || loop.length < 3) return null;
      loops.push(loop.map((vertex) => table[vertex]));
    }
    const outers = loops.filter((loop) => turn(loop) > 0);
    const inners = loops.filter((loop) => turn(loop) < 0);
    if (outers.length !== 1 || outers.length + inners.length !== loops.length) return null;
    const total = items.reduce((sum, item) => sum + ringArea(item.ring), 0);
    const covered = ringArea(outers[0]) - inners.reduce((sum, loop) => sum + ringArea(loop), 0);
    if (Math.abs(covered - total) > 0.05 * total) return null;
    return {
      ring: closedRing(outers[0]),
      holes: inners.filter((loop) => ringArea(loop) >= CONFIG.minHoleArea).map(closedRing),
    };
  }

  /** The footprint and the part on its edge become two buildings that share a wall. */
  function addAsTwoBuildings(ctx, primary, part) {
    const rest = ringDifference(primary.ring, part.ring);
    if (!rest) {
      toast('The part is not against the edge of the footprint, so it cannot be split in two buildings.');
      return;
    }
    const tagsOf = (item) => {
      const tags = { ...CONFIG.baseTags };
      const height = heightValue(item.props);
      if (height) tags.height = height;
      return tags;
    };
    const snapper = createSnapper(ctx, [rest, part.ring]);
    const lower = newBuildingActions(ctx, { ring: rest }, tagsOf(primary), snapper);
    const upper = newBuildingActions(ctx, { ring: part.ring }, tagsOf(part), snapper);
    if (!lower || !upper) {
      toast('Footprint has too few points.');
      return;
    }
    ctx.perform(
      ...snapper.nodeActions(),
      ...lower.actions,
      ...upper.actions,
      ...snapper.insertActions(),
      'Add two buildings from Rio buildings service',
    );
    ctx.select([lower.wayId, upper.wayId]);
    toast(`Added two buildings: ${describe(primary)} and ${describe(part)}.`);
  }

  /**
   * One building around the footprints, with a part for each of them and for what stands
   * on them: the way a single church or school with several bodies is mapped.
   */
  function addAsGroup(ctx, bases, candidates, flat = false) {
    let outline = bases[0].ring;
    for (const base of bases.slice(1)) {
      outline = outline && ringUnion(outline, base.ring);
    }
    if (!outline) {
      toast('These footprints do not share a wall, so they cannot get one outline.');
      return;
    }
    const parts = [];
    [...bases, ...bases.flatMap((base) => stackAbove(base, candidates))].forEach((item) => {
      if (!parts.some((known) => known.key === item.key)) parts.push(item);
    });
    const top = Math.max(...parts.map(heightOf));
    const tags = { ...CONFIG.baseTags };
    if (top >= CONFIG.minHeight) tags.height = String(Math.round(top * 10) / 10);
    const built = newBuildingActions(ctx, { ring: outline }, tags);
    if (!built) {
      toast('Footprint has too few points.');
      return;
    }
    ctx.perform(...built.actions, 'Add building from Rio buildings service');
    if (flat) {
      ctx.select([built.wayId]);
      toast(`Building added${tags.height ? `, ${tags.height} m` : ''}.`);
      return;
    }
    const result = addPartsTo(ctx, built.wayId, parts, (item) => partTags(item, parts), null, top);
    if (!result) {
      toast('Building added.');
      ctx.select([built.wayId]);
      return;
    }
    ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
    ctx.select([built.wayId]);
    toast(`Building added with ${result.described.length} part(s): ${result.described.join('; ')}`);
  }

  /** Alt+Shift+click: the building already mapped here gets the address and name, and keeps its shape. */
  function tagsOnlyAt(ctx, loc, primary, candidates) {
    const found = findExistingBuilding(ctx, representativePoints(primary, loc));
    if (!found) {
      toast('No building is mapped here yet.');
      return;
    }
    const wanted = addressTags(addressFor([primary, ...overlappingParts(primary, candidates)]));
    if (!Object.keys(wanted).length) {
      toast('The cadastre has no address for this footprint.');
      return;
    }
    let result;
    ctx.batch(() => {
      result = applyTagsOnly(ctx, found.way.id, CONFIG.sourceTag ? { ...wanted, source: CONFIG.sourceTag } : wanted);
    });
    if (result.set.length) addChangesetSource(ctx);
    ctx.select([found.way.id]);
    toast(tagsOnlyText(result));
  }

  async function onClick(event) {
    const ctx = getContext();
    if (!ctx || !shouldHandle(ctx, event)) return;
    swallow(event);
    if (compose.open) {
      composeToggleAt(ctx, event);
      return;
    }
    if (busy) return;
    hidePreview();

    const rect = mapNodeOf(ctx).getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const loc = ctx.projection.invert([x, y]);
    const radius = Math.min(
      Math.max(CONFIG.searchRadiusPx * metersPerPixel(ctx, x, y), 0.5),
      CONFIG.maxRadiusMeters,
    );

    busy = true;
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
      toast(`Request failed: ${err.message}`);
    } finally {
      busy = false;
      hover.cache = null;
      if (hover.inMap && event[CONFIG.modifierKey]) schedulePreview();
    }
  }

  // Hover preview. While the modifier is held, the footprint under the cursor
  // and its overlapping tiers are drawn over the map, before anything is clicked.

  const PREVIEW_COLORS = ['#ff9f0a', '#bf5af2', '#ff375f', '#30d158', '#64d2ff'];
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const hover = {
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
  function addCursorRule() {
    const rule = 'html.building-picker-armed, html.building-picker-armed * { cursor: copy !important; }';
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

  function ensurePreviewElements() {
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

  function hidePreview() {
    clearTimeout(hover.timer);
    hover.sequence += 1;
    hover.target = null;
    cancelAnimationFrame(hover.frame);
    hover.frame = 0;
    if (!hover.svg) return;
    hover.svg.style.display = 'none';
    hover.label.style.display = 'none';
    document.documentElement.classList.remove('building-picker-armed');
  }

  function previewAction(ctx, target) {
    const { primary, candidates, loc } = target;
    const plan = classify(ctx, loc, primary, false);
    if (plan.kind === 'conflict') return 'Existing building differs in size: nothing will change';
    const pending = pendingParts(ctx, primary, candidates).length;
    if (plan.kind === 'container') return `Click: add as part of the building here (+${pending} on it)`;
    const base = plan.kind === 'update' ? 'Click: update outline' : 'Click: add building';
    return pending ? `${base} + ${pending} part(s)` : base;
  }

  function drawPreview() {
    hover.frame = 0;
    const ctx = getContext();
    const target = hover.target;
    if (!ctx || !target || !hover.svg) return;
    const rect = mapNodeOf(ctx).getBoundingClientRect();
    // The overlay covers exactly the map, so shapes never spill over the side panel.
    hover.svg.style.left = `${rect.left}px`;
    hover.svg.style.top = `${rect.top}px`;
    hover.svg.style.width = `${rect.width}px`;
    hover.svg.style.height = `${rect.height}px`;
    const toPoints = (ring) =>
      ring
        .map((p) => {
          const [x, y] = ctx.project(p);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');
    while (hover.svg.firstChild) hover.svg.removeChild(hover.svg.firstChild);
    const shapes = [
      ...target.parts.map((part, i) => ({ part, color: PREVIEW_COLORS[i % PREVIEW_COLORS.length], width: 2, fill: 0.18 })),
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
      hover.svg.appendChild(outline);
    });
    shapes.forEach(({ part, color, width, fill }) => {
      const polygon = document.createElementNS(SVG_NS, 'polygon');
      polygon.setAttribute('points', toPoints(part.ring));
      polygon.setAttribute('fill', color);
      polygon.setAttribute('fill-opacity', String(fill));
      polygon.setAttribute('stroke', color);
      polygon.setAttribute('stroke-width', String(width));
      polygon.setAttribute('stroke-linejoin', 'round');
      hover.svg.appendChild(polygon);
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

  async function refreshPreview() {
    const ctx = getContext();
    if (!ctx || !hover.inMap || busy) return;
    const sequence = ++hover.sequence;
    const rect = mapNodeOf(ctx).getBoundingClientRect();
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
      const target = { loc, primary, candidates, parts };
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

  function hidePreviewShapes() {
    cancelAnimationFrame(hover.frame);
    hover.frame = 0;
    if (!hover.svg) return;
    hover.svg.style.display = 'none';
    hover.label.style.display = 'none';
    document.documentElement.classList.remove('building-picker-armed');
  }

  function schedulePreview() {
    clearTimeout(hover.timer);
    hover.timer = setTimeout(refreshPreview, 90);
  }

  function updateHover(event) {
    const ctx = getContext();
    if (!ctx) return;
    hover.x = event.clientX;
    hover.y = event.clientY;
    hover.inMap = overMap(ctx, event.target);
    if (event[CONFIG.modifierKey] && hover.inMap && !busy && !compose.open) {
      ensurePreviewElements();
      schedulePreview();
    } else {
      hidePreview();
    }
  }

  function onKey(event) {
    const modifier = CONFIG.modifierKey.replace('Key', '');
    const isModifier = event.key && event.key.toLowerCase() === modifier;
    if (!isModifier) return;
    if (event.type === 'keydown' && hover.inMap && !busy) {
      ensurePreviewElements();
      schedulePreview();
    } else if (event.type === 'keyup') {
      hidePreview();
    }
  }

  /**
   * The footprints that stand on this one: the ones overlapping it that come later in
   * the order of height, with the larger footprint first among equal heights.
   */
  function stackAbove(item, candidates) {
    const gain = (other) => heightOf(other) - heightOf(item);
    const comesAfter = (other) =>
      gain(other) > 0.05 || (Math.abs(gain(other)) <= 0.05 && other.area < item.area);
    return candidates
      .filter(
        (other) =>
          other.key !== item.key &&
          comesAfter(other) &&
          boundsOverlap(other.bounds, item.bounds) &&
          (interiorShare(other, item) >= 0.5 || interiorShare(item, other) >= 0.5),
      )
      .sort((a, b) => heightOf(a) - heightOf(b));
  }

  // Compose panel. Alt+right click opens it: the footprints grouped by base, what to merge,
  // what to leave out, and what happens to a building already mapped there. The plan is
  // computed from data only. The map overlay, the summary and the edit all read that plan.

  const compose = {
    open: false,
    loc: null,
    click: null,
    items: [],
    primaryKey: null,
    promoted: new Set(),
    split: new Set(),
    bases: [],
    mode: new Map(),
    include: new Set(),
    flat: false,
    unionBases: true,
    unionHeight: null,
    groups: [],
    groupOn: new Map(),
    groupHeight: new Map(),
    existingAction: null,
    removeParts: false,
    fields: { ...CONFIG.addressFields },
    plan: null,
    focus: null,
    panel: null,
    svg: null,
    frame: 0,
    checked: false,
  };

  function partUse(code) {
    if (CONFIG.neverCodes.includes(code)) return 'never';
    if (CONFIG.optionalCodes.includes(code)) return 'optional';
    return 'default';
  }

  function round1(value) {
    return Math.round(value * 10) / 10;
  }

  function closedRing(ring) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
  }

  /** A footprint that exists only in the plan, such as a merged body or a merged roof piece. */
  function virtualItem(key, ring, height, code) {
    const closed = closedRing(ring);
    return {
      key,
      ring: closed,
      props: { [CONFIG.heightProperty]: height, [CONFIG.typeProperty]: code },
      bounds: ringBounds(closed),
      area: ringArea(closed),
      code,
      virtual: true,
    };
  }

  /** One ring around footprints that share walls, in whatever order they touch. */
  function unionAll(items) {
    if (!items.length) return null;
    let ring = items[0].ring;
    const rest = items.slice(1);
    while (rest.length) {
      const index = rest.findIndex((item) => ringUnion(ring, item.ring));
      if (index < 0) return null;
      ring = ringUnion(ring, rest[index].ring);
      rest.splice(index, 1);
    }
    return ring;
  }

  /** The house number in the cadastre code: the last digits, when they are not all zero. */
  function houseNumberOf(item) {
    const record = addressOf(item);
    if (record) return record.number;
    const code = String(item.props.CLNP || '').trim();
    if (!/^\d{11}$/.test(code)) return null;
    const number = String(Number(code.slice(6)));
    return number === '0' ? null : number;
  }

  function composeInit(loc, candidates, nearby) {
    const usable = (item) => partUse(item.code) !== 'never';
    const pool = nearby.filter(usable);
    candidates.filter(usable).forEach((item) => {
      if (!pool.some((known) => known.key === item.key) && nearby.some((n) => boundsOverlap(n.bounds, item.bounds))) {
        pool.push(item);
      }
    });
    compose.loc = loc;
    compose.items = pool.slice(0, 40);
    compose.primaryKey = choosePrimary(nearby, candidates).key;
    compose.promoted = new Set();
    compose.split = new Set();
    compose.mode = new Map();
    compose.include = new Set();
    compose.groupOn = new Map();
    compose.groupHeight = new Map();
    compose.flat = false;
    compose.unionBases = true;
    compose.unionHeight = null;
    compose.existingAction = null;
    compose.removeParts = false;
    compose.fields = { ...CONFIG.addressFields };
    compose.focus = null;
    compose.plan = null;
    composeLayout(true);
  }

  /**
   * Works out which footprints are bases, which base each other footprint stands on, and
   * which roof pieces touch across the divide between bases. A part can be promoted to a
   * base on purpose, for a footprint the service draws as the whole lot or yard.
   */
  function composeLayout(fresh) {
    const items = compose.items;
    const isBody = (item) => CONFIG.baseCodes.includes(item.code) || compose.promoted.has(item.key);
    let bases = items.filter(isBody);
    if (!bases.length) {
      bases = items.filter(
        (item) => !items.some((other) => other.key !== item.key && stackAbove(other, items).some((above) => above.key === item.key)),
      );
    }
    const owner = new Map([...ownersOf(bases, items)].map(([key, base]) => [key, base.key]));
    const sorted = (list) =>
      list.slice().sort((a, b) => (Math.abs(heightOf(a) - heightOf(b)) > 0.05 ? heightOf(a) - heightOf(b) : b.area - a.area));
    compose.bases = bases.map((base) => ({
      item: base,
      promoted: compose.promoted.has(base.key),
      parts: sorted(items.filter((item) => owner.get(item.key) === base.key)),
    }));

    if (fresh) {
      const root =
        compose.bases.find((entry) => entry.item.key === compose.primaryKey) ||
        compose.bases.find((entry) => entry.parts.some((part) => part.key === compose.primaryKey)) ||
        compose.bases[0];
      compose.mode = new Map(compose.bases.map((entry) => [entry.item.key, entry === root ? 'in' : 'ignore']));
      compose.include = new Set();
      compose.bases.forEach((entry) =>
        entry.parts.forEach((part) => {
          if (partUse(part.code) === 'default') compose.include.add(part.key);
        }),
      );
    }

    // Roof pieces of different bases that touch across the divide between the bases.
    const parent = new Map();
    const find = (key) => (parent.get(key) === key ? key : (parent.set(key, find(parent.get(key))), parent.get(key)));
    const all = compose.bases.flatMap((entry) => entry.parts.map((part) => ({ part, base: entry.item.key })));
    all.forEach(({ part }) => parent.set(part.key, part.key));
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        if (all[i].base === all[j].base || !boundsOverlap(all[i].part.bounds, all[j].part.bounds)) continue;
        if (ringUnion(all[i].part.ring, all[j].part.ring)) parent.set(find(all[i].part.key), find(all[j].part.key));
      }
    }
    const byRoot = new Map();
    all.forEach(({ part }) => {
      const key = find(part.key);
      byRoot.set(key, [...(byRoot.get(key) || []), part]);
    });
    compose.groups = [];
    byRoot.forEach((members) => {
      if (members.length < 2) return;
      const ring = unionAll(members);
      if (!ring) return;
      const heights = [...new Set(members.map(roundedHeight))].sort((a, b) => a - b);
      compose.groups.push({ id: `g${compose.groups.length}`, keys: members.map((m) => m.key), heights, ring: closedRing(ring), members });
    });
  }

  /** Turns a part into a building of its own, or back into a part. */
  function composeTogglePromoted(key) {
    const before = new Map(compose.bases.flatMap((entry) => entry.parts.map((part) => [part.key, entry.item.key])));
    if (compose.promoted.has(key)) {
      compose.promoted.delete(key);
      compose.mode.delete(key);
      composeLayout(false);
      if (compose.items.find((item) => item.key === key) && !compose.include.has(key) && partUse(compose.items.find((item) => item.key === key).code) === 'default') {
        compose.include.add(key);
      }
    } else {
      compose.promoted.add(key);
      compose.mode.set(key, 'in');
      // The footprint it stood on was the lot or yard, so it leaves the building.
      const yard = before.get(key);
      if (yard && compose.mode.get(yard) === 'in') compose.mode.set(yard, 'ignore');
      composeLayout(false);
      compose.include.delete(key);
      compose.bases.forEach((entry) =>
        entry.parts.forEach((part) => {
          if (partUse(part.code) === 'default' && !compose.include.has(part.key) && !before.has(part.key)) compose.include.add(part.key);
        }),
      );
    }
    compose.bases.forEach((entry) => {
      if (!compose.mode.has(entry.item.key)) compose.mode.set(entry.item.key, 'ignore');
    });
  }

  function composeUnionHeight(baseItems) {
    const options = [...new Set(baseItems.map(roundedHeight))].sort((a, b) => a - b);
    if (options.includes(compose.unionHeight)) return { options, value: compose.unionHeight };
    const largest = baseItems.slice().sort((a, b) => b.area - a.area)[0];
    return { options, value: roundedHeight(largest) };
  }

  /** The building for one set of bases: outline, parts and what to do with a building already there. */
  function composeBuilding(ctx, entry, plan) {
    const s = compose;
    const baseItems = entry.bases.map((base) => base.item);
    let shape = null;
    if (baseItems.length === 1) shape = { ring: baseItems[0].ring, holes: [] };
    else {
      const plain = unionAll(baseItems);
      shape = plain ? { ring: plain, holes: [] } : unionShape(baseItems);
    }
    if (!shape) {
      plan.notes.push('The bases in this building do not share a wall. Set one of them to a separate building.');
      return null;
    }
    const outlineRing = shape.ring;
    const holes = shape.holes;
    const merged = baseItems.length > 1 && s.unionBases;
    const uppers = [];
    entry.bases.forEach((base) =>
      base.parts.forEach((part) => {
        if (s.include.has(part.key)) uppers.push(part);
        else plan.ignored.push(part);
      }),
    );

    let ground = null;
    const baseParts = [];
    if (merged) {
      const { value } = composeUnionHeight(baseItems);
      const tallest = baseItems.slice().sort((a, b) => b.area - a.area)[0];
      ground = virtualItem('body', outlineRing, value, tallest.code);
      ground.holes = holes;
    } else if (baseItems.length === 1) {
      ground = baseItems[0];
    } else {
      baseParts.push(...baseItems);
    }

    let upperItems = uppers.slice();
    if (entry.main) {
      plan.unionInfo = {
        shown: baseItems.length > 1,
        feasible: true,
        height: baseItems.length > 1 ? composeUnionHeight(baseItems) : null,
        holes: holes.map((ring) => Math.round(ringArea(ring))),
      };
      plan.groupInfo = new Map();
    }
    s.groups.forEach((group) => {
      const here = group.members.filter((member) => entry.bases.some((base) => base.parts.some((part) => part.key === member.key)));
      const owners = new Set(here.map((member) => entry.bases.findIndex((base) => base.parts.includes(member))));
      if (!entry.main || here.length < 2 || owners.size < 2) return;
      const heights = [...new Set(here.map(roundedHeight))].sort((a, b) => a - b);
      const spread = heights[heights.length - 1] - heights[0];
      const info = {
        enabled: true,
        reason: '',
        heights,
        count: here.length,
        on: s.groupOn.has(group.id)
          ? s.groupOn.get(group.id)
          : spread <= CONFIG.unionDefaultSpread && here.every((member) => partUse(member.code) === 'default'),
      };
      let ring = null;
      if (!merged) {
        info.enabled = false;
        info.reason = 'Merge the bases into one body first.';
      } else if (here.some((member) => !upperItems.some((item) => item.key === member.key))) {
        info.enabled = false;
        info.reason = 'Include all the pieces to merge them.';
      } else {
        ring = unionAll(here);
        if (!ring) {
          info.enabled = false;
          info.reason = 'The pieces do not share a wall.';
        }
      }
      plan.groupInfo.set(group.id, info);
      if (info.enabled && info.on && !s.flat) {
        const chosen = s.groupHeight.get(group.id);
        const value = heights.includes(chosen) ? chosen : heights[heights.length - 1];
        info.height = value;
        const sample = here.slice().sort((a, b) => heightOf(b) - heightOf(a))[0];
        const virtual = virtualItem(`merge-${group.id}`, ring, value, sample.code);
        virtual.mergedFrom = here;
        upperItems = upperItems.filter((item) => !here.some((member) => member.key === item.key));
        upperItems.push(virtual);
      }
    });

    const cluster = [...(ground ? [ground] : []), ...baseParts, ...upperItems];
    const tagsOf = (item) => {
      const tags = partTags(item, cluster);
      const kind = CONFIG.partKinds[item.code];
      if (kind) tags['building:part'] = kind;
      return tags;
    };
    const top = Math.max(...cluster.map(heightOf));
    const chosen = baseItems.slice().sort((a, b) => b.area - a.area)[0];
    const outlineBase = outlineTags(chosen.props);
    delete outlineBase.height;
    if (top >= CONFIG.minHeight) outlineBase.height = String(round1(top));
    const record = addressFor([...baseItems].sort((a, b) => b.area - a.area));
    Object.assign(outlineBase, addressTags(record, s.fields));

    const parts = [];
    if (!s.flat) {
      const rows = [
        ...baseParts.map((item) => ({ item, role: 'base' })),
        ...upperItems.map((item) => ({ item, role: 'upper' })),
      ];
      rows.forEach(({ item, role }) => parts.push({ item, role, tags: tagsOf(item), ring: item.ring }));
    }
    const needsGround = Boolean(ground) && !s.flat && upperItems.length > 0;
    const groundPart = needsGround ? { item: ground, role: 'ground', tags: tagsOf(ground), ring: ground.ring } : null;

    const building = {
      address: record,
      main: entry.main,
      flat: s.flat,
      outline: { ring: outlineRing, holes, tags: outlineBase },
      ground: groundPart,
      parts,
      top,
      existing: null,
      options: [],
      blocked: false,
      bases: baseItems,
    };

    const probe = virtualItem('outline', outlineRing, top, 'A101');
    const found = classify(ctx, s.loc, probe, false, true);
    if (found.outline) {
      const ring = ctx.graph().childNodes(found.outline).map((node) => node.loc);
      const olds = partsInside(ctx, found.outline);
      const options = [
        { value: 'update', label: `Update its outline${olds.length ? ` (it has ${olds.length} part${olds.length === 1 ? '' : 's'})` : ''}`, enabled: found.kind !== 'create' && (!found.relation || holes.length > 0), reason: found.relation && !holes.length ? 'It is a multipolygon and the new outline has no hole.' : '' },
        { value: 'parts', label: 'Add the selection to it as parts', enabled: found.kind === 'container' && !s.flat && !holes.length && !found.relation, reason: holes.length || found.relation ? 'Not for a building with a hole.' : found.kind !== 'container' ? 'Only when the selection lies inside it.' : 'Not with a building without parts.' },
        { value: 'create', label: 'Ignore it and create a new building', enabled: true, reason: '' },
        { value: 'tags', label: 'Only set its address and name, keep its shape', enabled: Object.keys(outlineBase).some((key) => FILL_KEYS.includes(key)), reason: 'The cadastre has no address for it.' },
      ];
      if (found.kind === 'create') options[0].enabled = false;
      const fallback = { update: 'update', container: 'parts', conflict: null, create: 'create' }[found.kind];
      let action = entry.main ? s.existingAction : null;
      if (!entry.main) action = found.kind === 'update' ? 'update' : 'create';
      if (!action || !options.find((option) => option.value === action && option.enabled)) {
        action = options.find((option) => option.value === fallback && option.enabled) ? fallback : null;
      }
      if (found.kind === 'create' && found.inside) action = 'create';
      building.existing = {
        kind: found.kind,
        way: found.outline,
        relation: found.relation || null,
        ring,
        olds,
        action,
        removeParts: s.flat ? true : entry.main && s.removeParts,
        inside: Boolean(found.inside),
      };
      building.options = options;
      if (found.kind === 'create') building.existing = found.inside ? { ...building.existing, action: 'create' } : null;
      if (entry.main && building.existing && !action) {
        building.blocked = true;
        plan.notes.push('An existing building here differs a lot in size. Choose what to do with it.');
      }
    }
    return building;
  }

  /**
   * A part marked as split off becomes a building of its own and the base loses its footprint,
   * so the base keeps the rest of its shape. Parts standing on the split part go with it.
   */
  function composeExpand(base, plan) {
    const splits = base.parts.filter((part) => compose.split.has(part.key));
    if (!splits.length) return { main: base, extra: [] };
    let ring = base.item.ring;
    const extra = [];
    for (const part of splits) {
      const rest = ringDifference(ring, part.ring);
      if (!rest) {
        plan.notes.push(`${describe(part)} is not against the edge of its base, so it cannot be split off.`);
        return null;
      }
      ring = closedRing(rest);
      extra.push({
        item: part,
        promoted: false,
        parts: base.parts.filter((other) => other.key !== part.key && !compose.split.has(other.key) && insideRing(other, part.ring)),
      });
    }
    const moved = new Set(extra.flatMap((entry) => entry.parts.map((part) => part.key)));
    const item = { ...base.item, ring, bounds: ringBounds(ring), area: ringArea(ring) };
    return {
      main: { item, promoted: base.promoted, parts: base.parts.filter((part) => !compose.split.has(part.key) && !moved.has(part.key)) },
      extra,
    };
  }

  function composePlan(ctx) {
    const s = compose;
    const plan = { buildings: [], ignored: [], notes: [], ok: false, unionInfo: null, groupInfo: new Map() };
    const inBases = [];
    const entries = [];
    const extras = [];
    for (const base of s.bases) {
      const mode = s.mode.get(base.item.key);
      if (mode === 'ignore') {
        plan.ignored.push(base.item, ...base.parts);
        continue;
      }
      const expanded = composeExpand(base, plan);
      if (!expanded) return plan;
      if (mode === 'in') inBases.push(expanded.main);
      else entries.push({ bases: [expanded.main], main: false });
      extras.push(...expanded.extra);
    }
    if (inBases.length) entries.unshift({ bases: inBases, main: true });
    extras.forEach((base) => entries.push({ bases: [base], main: false }));
    if (!entries.length) {
      plan.notes.push('Choose at least one base to map.');
      return plan;
    }
    for (const entry of entries) {
      const building = composeBuilding(ctx, entry, plan);
      if (!building) return plan;
      plan.buildings.push(building);
    }
    plan.ok = !plan.buildings.some((building) => building.blocked);
    return plan;
  }

  /**
   * A new building whose outline has holes: the outer way and an inner way for each hole,
   * with the building tags on a multipolygon relation. The ground part, when there is one,
   * is a second relation on the same ways, so a hole passes through every layer. Parts are
   * plain ways that snap to the same nodes.
   */
  function createMultipolygonBuilding(ctx, building) {
    const iD = (ctx && ctx.lib) || window.iD;
    const holes = building.outline.holes;
    const parts = building.flat ? [] : building.parts;
    const snapper = createSnapper(ctx, [building.outline.ring, ...holes, ...parts.map((part) => part.ring)]);
    const outer = newBuildingActions(ctx, { ring: building.outline.ring }, {}, snapper);
    const inners = holes.map((ring) => newBuildingActions(ctx, { ring }, {}, snapper));
    if (!outer || inners.some((inner) => !inner)) return null;
    const members = [
      { id: outer.wayId, type: 'way', role: 'outer' },
      ...inners.map((inner) => ({ id: inner.wayId, type: 'way', role: 'inner' })),
    ];
    const relation = new iD.osmRelation({ tags: { type: 'multipolygon', ...building.outline.tags }, members });
    const actions = [...outer.actions, ...inners.flatMap((inner) => inner.actions), iD.actionAddEntity(relation)];
    let added = 0;
    if (building.ground && !building.flat) {
      const ground = new iD.osmRelation({ tags: { type: 'multipolygon', ...building.ground.tags }, members });
      actions.push(iD.actionAddEntity(ground));
      added++;
    }
    parts.forEach((part) => {
      const built = newBuildingActions(ctx, { ring: part.ring }, part.tags, snapper);
      if (!built) return;
      actions.push(...built.actions);
      added++;
    });
    ctx.perform(...snapper.nodeActions(), ...actions, ...snapper.insertActions(), 'Add building with a hole from Rio buildings service');
    return { id: relation.id, parts: added };
  }

  /**
   * An existing building takes an outline with holes. Its outer way is kept (same id and
   * nodes where they still match) and the building tags move to a multipolygon relation,
   * which is the existing relation when the building already was one. Old inner ways are
   * replaced by the new ones. A ground part is added as a relation on the same ways.
   */
  function updateMultipolygonBuilding(ctx, building) {
    const iD = (ctx && ctx.lib) || window.iD;
    const existing = building.existing;
    const before = ctx.graph();
    const outerId = existing.way.id;
    const relationId = existing.relation ? existing.relation.id : null;
    const outerWay = before.entity(outerId);
    const oldRelation = relationId ? before.entity(relationId) : null;
    const oldInners = oldRelation ? oldRelation.members.filter((m) => m.type === 'way' && m.role === 'inner').map((m) => m.id) : [];
    const olds = existing.removeParts ? partsInside(ctx, outerWay) : [];
    const oldGrounds = existing.removeParts
      ? before.parentRelations(outerWay).filter((r) => r.id !== relationId && r.tags && r.tags['building:part'])
      : [];

    const replace = replaceGeometryAction(ctx, outerWay, { ring: building.outline.ring, props: {} }, true, null, [
      ...olds.map((part) => part.id),
      ...oldInners,
    ]);
    if (!replace) return null;
    ctx.perform(
      replace,
      ...oldGrounds.map((r) => iD.actionDeleteRelation(r.id)),
      ...olds.map((part) => iD.actionDeleteWay(part.id)),
      ...oldInners.filter((id) => ctx.graph().hasEntity(id)).map((id) => iD.actionDeleteWay(id)),
      'Update building outline from Rio buildings service',
    );

    const holes = building.outline.holes;
    const parts = building.flat ? [] : building.parts.filter((part) => !isMappedPart(ctx, part.item));
    const snapper = createSnapper(ctx, [...holes, ...parts.map((part) => part.ring)], { include: [outerId] });
    const inners = holes.map((ring) => newBuildingActions(ctx, { ring }, {}, snapper));
    if (inners.some((inner) => !inner)) return null;
    const members = [
      { id: outerId, type: 'way', role: 'outer' },
      ...inners.map((inner) => ({ id: inner.wayId, type: 'way', role: 'inner' })),
    ];
    const current = ctx.graph();
    const baseTags = oldRelation ? current.entity(relationId).tags : current.entity(outerId).tags;
    const tags = { ...baseTags };
    const wanted = building.outline.tags;
    if (wanted.height) {
      const height = Number(tags.height);
      if (building.flat || !Number.isFinite(height) || height < Number(wanted.height)) tags.height = wanted.height;
    }
    Object.assign(tags, fillMissing(tags, wanted).tags, { type: 'multipolygon' });

    const actions = [...inners.flatMap((inner) => inner.actions)];
    let relation = oldRelation;
    if (oldRelation) {
      actions.push((g) => g.replace(g.entity(relationId).update({ members, tags })));
    } else {
      relation = new iD.osmRelation({ tags, members });
      actions.push(iD.actionAddEntity(relation));
      actions.push((g) => g.replace(g.entity(outerId).update({ tags: {} })));
    }
    const hasGround = current.parentRelations(current.entity(outerId)).some((r) => r.tags && r.tags['building:part']);
    let added = 0;
    if (building.ground && !building.flat && !hasGround && !hasPartsInside(ctx, current.entity(outerId), building.outline.ring)) {
      actions.push(iD.actionAddEntity(new iD.osmRelation({ tags: { type: 'multipolygon', ...building.ground.tags }, members })));
      added++;
    }
    parts.forEach((part) => {
      const built = newBuildingActions(ctx, { ring: part.ring }, part.tags, snapper);
      if (!built) return;
      actions.push(...built.actions);
      added++;
    });
    ctx.perform(...snapper.nodeActions(), ...actions, ...snapper.insertActions(), 'Set building tags from Rio buildings service');
    const height = tags.height ? `, ${tags.height} m` : '';
    return {
      id: relation.id,
      text: `Updated the building with ${holes.length} hole(s)${height}${added ? ` and ${added} part(s)` : ''}${olds.length ? `, removed ${olds.length} old part(s)` : ''}.`,
    };
  }

  /** Runs one building of the plan against the editor. */
  function composeExecute(ctx, building) {
    const iD = (ctx && ctx.lib) || window.iD;
    const existing = building.existing;
    const action = existing ? existing.action : 'create';
    const tagMap = new Map(building.parts.map((part) => [part.item.key, part.tags]));
    if (building.ground) tagMap.set(building.ground.item.key, building.ground.tags);

    if (action === 'tags') {
      const tagId = existing.relation ? existing.relation.id : existing.way.id;
      const result = applyTagsOnly(ctx, tagId, building.outline.tags);
      return { id: tagId, text: tagsOnlyText(result) };
    }

    if (action === 'parts') {
      const outline = ctx.graph().entity(existing.way.id);
      const outlineHeight = Number(outline.tags.height);
      const rows = [...(building.ground ? [building.ground] : []), ...building.parts];
      const items = rows.map((row) => row.item).filter((item) => !isMappedPart(ctx, item));
      if (!items.length) return { id: outline.id, text: 'Everything selected is already mapped as parts here.' };
      const tagsFor = (item) => {
        const tags = { ...tagMap.get(item.key) };
        if (!tags.min_height && Number.isFinite(outlineHeight) && outlineHeight >= 0.5 && heightOf(item) > outlineHeight + 0.05) {
          tags.min_height = String(round1(outlineHeight));
        }
        return tags;
      };
      const empty = !hasPartsInside(ctx, outline, existing.ring);
      const groundTags = empty
        ? Number.isFinite(outlineHeight)
          ? withSource({ 'building:part': 'yes', height: String(outline.tags.height) })
          : withSource({ 'building:part': 'yes' })
        : null;
      const result = addPartsTo(ctx, outline.id, items, tagsFor, groundTags, Math.max(...items.map(heightOf)));
      if (!result) return { id: outline.id, text: 'Footprint has too few points.' };
      ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
      applyTagsOnly(ctx, outline.id, building.outline.tags);
      return { id: outline.id, text: `Added ${items.length} part(s) to the building here.` };
    }

    let outlineId;
    let removed = 0;
    const needsRelations = Boolean(building.outline.holes && building.outline.holes.length) && action !== 'tags';
    if (needsRelations && (!iD.osmRelation || !iD.actionDeleteRelation)) {
      return { id: null, text: 'This editor does not give the script access to relations, so a building with a hole cannot be made. Nothing changed.' };
    }
    if (action === 'update' && building.outline.holes && building.outline.holes.length) {
      const made = updateMultipolygonBuilding(ctx, building);
      if (!made) return { id: null, text: 'Footprint has too few points.' };
      return { id: made.id, text: made.text };
    }
    if (action === 'update') {
      const olds = existing.removeParts ? partsInside(ctx, existing.way) : [];
      const replace = replaceGeometryAction(ctx, existing.way, { ring: building.outline.ring, props: {} }, true, null, olds.map((part) => part.id));
      if (!replace) return { id: null, text: 'Footprint has too few points.' };
      ctx.perform(replace, ...olds.map((part) => iD.actionDeleteWay(part.id)), 'Update building outline from Rio buildings service');
      outlineId = existing.way.id;
      removed = olds.length;
      const wanted = building.outline.tags;
      ctx.perform((g) => {
        const way = g.entity(outlineId);
        const tags = { ...way.tags };
        if (wanted.height) {
          const current = Number(tags.height);
          if (building.flat || !Number.isFinite(current) || current < Number(wanted.height)) tags.height = wanted.height;
        }
        return g.replace(way.update({ tags: fillMissing(tags, wanted).tags }));
      }, 'Set building tags from Rio buildings service');
    } else if (building.outline.holes && building.outline.holes.length) {
      const made = createMultipolygonBuilding(ctx, building);
      if (!made) return { id: null, text: 'Footprint has too few points.' };
      const height = building.outline.tags.height ? `, ${building.outline.tags.height} m` : '';
      return {
        id: made.id,
        text: `Added a building with ${building.outline.holes.length} hole(s)${height}${made.parts ? ` and ${made.parts} part(s)` : ''}.`,
      };
    } else {
      const built = newBuildingActions(ctx, { ring: building.outline.ring }, building.outline.tags);
      if (!built) return { id: null, text: 'Footprint has too few points.' };
      ctx.perform(...built.actions, 'Add building from Rio buildings service');
      outlineId = built.wayId;
    }

    let added = 0;
    if (!building.flat) {
      const todo = building.parts.filter((part) => !isMappedPart(ctx, part.item));
      const needGround = building.ground && !isMappedPart(ctx, building.ground.item);
      if (todo.length || needGround) {
        const result = addPartsTo(
          ctx,
          outlineId,
          todo.map((part) => part.item),
          (item) => tagMap.get(item.key),
          needGround ? building.ground.tags : null,
          building.top,
        );
        if (result) {
          ctx.perform(...result.actions, 'Add building parts from Rio buildings service');
          added = result.described.length;
        }
      }
    }
    const verb = action === 'update' ? 'Updated the building' : 'Added a building';
    const height = building.outline.tags.height ? `, ${building.outline.tags.height} m` : '';
    return {
      id: outlineId,
      text: `${verb}${height}${added ? ` with ${added} part(s)` : ''}${removed ? `, removed ${removed} old part(s)` : ''}.`,
    };
  }

  function composeApply(given) {
    const ctx = given || getContext();
    if (!ctx || !compose.open) return;
    // The editor stays live under the panel, so the plan is rebuilt from its current state.
    const plan = composePlan(ctx);
    compose.plan = plan;
    if (!plan.ok) {
      composeRender();
      toast(plan.notes[0] || 'Nothing to apply with these choices.');
      return;
    }
    const messages = [];
    const before = ctx.graph();
    ctx.batch(() => {
      const ids = [];
      plan.buildings.forEach((building) => {
        const result = composeExecute(ctx, building);
        if (result.id) ids.push(result.id);
        messages.push(result.text);
      });
      if (ids.length) ctx.select(ids);
    });
    if (ctx.graph() !== before) addChangesetSource(ctx);
    composeClose();
    toast(messages.join(' '));
  }

  function composeClose() {
    compose.open = false;
    cancelAnimationFrame(compose.frame);
    compose.frame = 0;
    if (compose.panel) compose.panel.style.display = 'none';
    if (compose.svg) compose.svg.style.display = 'none';
  }

  // Panel. Every style goes through element.style, which a page policy on inline style
  // elements does not block.

  const PANEL_STYLE = {
    position: 'fixed',
    zIndex: '99996',
    boxSizing: 'border-box',
    overflowY: 'auto',
    padding: '10px',
    borderRadius: '8px',
    background: 'rgba(24,24,24,0.96)',
    color: '#fff',
    font: '13px/1.4 sans-serif',
    display: 'none',
    boxShadow: '0 4px 18px rgba(0,0,0,0.45)',
  };

  function css(node, declarations) {
    Object.assign(node.style, declarations);
    return node;
  }

  function make(tag, declarations, text) {
    const node = document.createElement(tag);
    if (declarations) css(node, declarations);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function composeEnsureUi() {
    if (compose.panel) return;
    compose.panel = css(make('div'), PANEL_STYLE);
    compose.panel.id = 'building-picker-panel';
    document.body.appendChild(compose.panel);
    compose.svg = document.createElementNS(SVG_NS, 'svg');
    compose.svg.id = 'building-picker-overlay';
    compose.svg.style.cssText =
      'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;z-index:99989;pointer-events:none;display:none;';
    document.body.appendChild(compose.svg);
  }

  function composePlace() {
    const ctx = getContext();
    if (!ctx || !compose.panel) return;
    const wrapper = document.querySelector('.main-map');
    const rect = (wrapper || mapNodeOf(ctx)).getBoundingClientRect();
    const top = Math.max(rect.top, 0) + 10;
    const width = Math.max(Math.min(340, rect.width - 20), 220);
    const clickX = compose.click ? compose.click.x : rect.left;
    // The panel goes on the side of the map away from the click, so the building stays visible.
    const right = clickX < rect.left + rect.width / 2;
    const left = right ? rect.left + rect.width - width - 10 : Math.max(rect.left, 0) + 10;
    css(compose.panel, {
      left: `${Math.max(left, 0)}px`,
      top: `${top}px`,
      width: `${width}px`,
      maxHeight: `${Math.max(window.innerHeight - top - 20, 160)}px`,
    });
  }

  function composeOpen() {
    composeEnsureUi();
    compose.open = true;
    compose.checked = false;
    composeRefresh();
  }

  function composeRefresh() {
    const ctx = getContext();
    if (!ctx || !compose.open) return;
    compose.plan = composePlan(ctx);
    composeRender();
    cancelAnimationFrame(compose.frame);
    composeDraw();
  }

  function composeSelfCheck() {
    const panel = compose.panel;
    const computed = window.getComputedStyle(panel);
    const box = panel.getBoundingClientRect();
    const sized = box.width > 0 && box.height > 0;
    const onScreen = !sized || (box.right > 0 && box.bottom > 0 && box.left < window.innerWidth && box.top < window.innerHeight);
    if (computed.position !== 'fixed' || !onScreen) {
      toast(`Building picker ${VERSION}: the panel could not be placed on the screen.`);
    }
  }

  function composeHeightLabel(item) {
    const height = heightValue(item.props);
    return height ? `${height} m` : 'n/a';
  }

  function composeChips(options, value, onPick, disabled) {
    const row = make('span', { display: 'inline-flex', gap: '4px', flexWrap: 'wrap', marginLeft: '6px' });
    options.forEach((option) => {
      const chip = make('button', {
        padding: '1px 7px',
        border: '1px solid #666',
        borderRadius: '10px',
        background: option === value ? '#0a84ff' : 'transparent',
        color: '#fff',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? '0.45' : '1',
        font: '12px sans-serif',
      }, `${option} m`);
      chip.disabled = Boolean(disabled);
      chip.addEventListener('click', () => onPick(option));
      row.appendChild(chip);
    });
    return row;
  }

  function composeCheckbox(label, checked, onChange, disabled, hint) {
    const row = make('label', { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', padding: '2px 0', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? '0.5' : '1' });
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = Boolean(checked);
    box.disabled = Boolean(disabled);
    box.addEventListener('change', () => onChange(box.checked));
    row.append(box, make('span', null, label));
    if (hint) row.appendChild(make('span', { color: '#ffb340', fontSize: '12px' }, hint));
    return row;
  }

  function composeLink(label, title, onClick, state = {}) {
    const button = make('button', {
      padding: '0 6px',
      border: '1px solid #666',
      borderRadius: '10px',
      background: state.active ? '#0a84ff' : 'transparent',
      color: state.active ? '#fff' : '#9ec9ff',
      cursor: state.disabled ? 'default' : 'pointer',
      opacity: state.disabled ? '0.45' : '1',
      font: '11px sans-serif',
      whiteSpace: 'nowrap',
    }, label);
    button.title = title;
    button.disabled = Boolean(state.disabled);
    button.addEventListener('click', onClick);
    return button;
  }

  function composeRender() {
    const panel = compose.panel;
    if (!panel) return;
    if (!compose.open) {
      panel.style.display = 'none';
      return;
    }
    composePlace();
    panel.style.display = 'block';
    panel.textContent = '';
    const plan = compose.plan;
    const heading = (text) => panel.appendChild(make('div', { fontWeight: 'bold', margin: '10px 0 3px', color: '#9ec9ff' }, text));
    const titleRow = make('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center' });
    titleRow.append(make('span', { fontWeight: 'bold' }, `Building picker ${VERSION}`), make('span', { color: '#aaa', fontSize: '12px' }, 'Enter applies, Esc cancels'));
    panel.appendChild(titleRow);

    heading('Footprints');
    compose.bases.forEach((entry, index) => {
      const mode = compose.mode.get(entry.item.key);
      const row = make('div', { margin: '4px 0 2px', padding: '3px 4px', borderRadius: '4px', background: 'rgba(255,255,255,0.06)' });
      const swatch = make('span', { display: 'inline-block', width: '10px', height: '10px', borderRadius: '2px', marginRight: '6px', background: PREVIEW_COLORS[index % PREVIEW_COLORS.length] });
      const house = houseNumberOf(entry.item);
      const head = make('div', { display: 'flex', alignItems: 'center', gap: '4px' });
      head.append(swatch, make('span', null, `${composeHeightLabel(entry.item)} · ${entry.item.code} · ${Math.round(entry.item.area)} m²${house ? ` · no. ${house}` : ''}`));
      if (entry.promoted) {
        head.appendChild(
          composeLink('Use as part again', 'This footprint is mapped as a building of its own. Click to make it a part again.', () => {
            composeTogglePromoted(entry.item.key);
            composeRefresh();
          }),
        );
      }
      row.appendChild(head);
      const modes = make('div', { display: 'flex', gap: '4px', marginTop: '3px' });
      [['in', 'In this building'], ['apart', 'Separate building'], ['ignore', 'Ignore']].forEach(([value, label]) => {
        const button = make('button', {
          padding: '2px 7px',
          border: '1px solid #666',
          borderRadius: '4px',
          background: mode === value ? '#0a84ff' : 'transparent',
          color: '#fff',
          cursor: 'pointer',
          font: '12px sans-serif',
        }, label);
        button.addEventListener('click', () => {
          compose.mode.set(entry.item.key, value);
          composeRefresh();
        });
        modes.appendChild(button);
      });
      row.appendChild(modes);
      row.addEventListener('mouseenter', () => {
        compose.focus = entry.item.key;
      });
      row.addEventListener('mouseleave', () => {
        compose.focus = null;
      });
      panel.appendChild(row);
      entry.parts.forEach((part) => {
        const kind = CONFIG.partKinds[part.code] || 'part';
        const optional = partUse(part.code) === 'optional';
        const line = composeCheckbox(
          `${composeHeightLabel(part)} · ${part.code} · ${Math.round(part.area)} m² · ${kind}`,
          compose.include.has(part.key) || compose.split.has(part.key),
          (checked) => {
            if (checked) compose.include.add(part.key);
            else compose.include.delete(part.key);
            composeRefresh();
          },
          mode === 'ignore' || compose.split.has(part.key),
          compose.split.has(part.key) ? 'own building' : optional && !compose.include.has(part.key) ? 'off by default' : '',
        );
        css(line, { marginLeft: '16px' });
        const rest = mode === 'ignore' ? null : ringDifference(entry.item.ring, part.ring);
        const split = compose.split.has(part.key);
        const buttons = make('span', { display: 'inline-flex', gap: '4px', marginLeft: 'auto' });
        buttons.append(
          composeLink(
            'Split off',
            rest || split
              ? 'Map this footprint as a building of its own, and the rest of the base as another building next to it.'
              : 'Only a part against the edge of its base can be split off.',
            (event) => {
              event.preventDefault();
              if (split) compose.split.delete(part.key);
              else compose.split.add(part.key);
              composeRefresh();
            },
            { active: split, disabled: mode === 'ignore' || (!rest && !split) },
          ),
          composeLink(
            'Use as building',
            'Map this footprint as the building, for when the footprint it stands on is only the lot or yard.',
            (event) => {
              event.preventDefault();
              compose.split.delete(part.key);
              composeTogglePromoted(part.key);
              composeRefresh();
            },
            { disabled: mode === 'ignore' },
          ),
        );
        line.appendChild(buttons);
        line.addEventListener('mouseenter', () => {
          compose.focus = part.key;
        });
        line.addEventListener('mouseleave', () => {
          compose.focus = null;
        });
        panel.appendChild(line);
      });
    });

    heading('Merge and structure');
    panel.appendChild(
      composeCheckbox('One building without parts', compose.flat, (checked) => {
        compose.flat = checked;
        composeRefresh();
      }),
    );
    if (plan && plan.unionInfo && plan.unionInfo.holes && plan.unionInfo.holes.length) {
      panel.appendChild(
        make('div', { color: '#ffb340', fontSize: '12px', padding: '2px 0' },
          `The bases enclose a hole (${plan.unionInfo.holes.map((area) => `${area} m²`).join(', ')}). The outline becomes a multipolygon.`),
      );
    }
    if (plan && plan.unionInfo && plan.unionInfo.shown) {
      const row = composeCheckbox('Merge the bases into one body', compose.unionBases, (checked) => {
        compose.unionBases = checked;
        composeRefresh();
      }, compose.flat);
      if (compose.unionBases && !compose.flat && plan.unionInfo.height) {
        row.appendChild(
          composeChips(plan.unionInfo.height.options, plan.unionInfo.height.value, (value) => {
            compose.unionHeight = value;
            composeRefresh();
          }),
        );
      }
      panel.appendChild(row);
    }
    compose.groups.forEach((group) => {
      const info = plan && plan.groupInfo.get(group.id);
      if (!info) return;
      const enabled = info.enabled && !compose.flat;
      const row = composeCheckbox(
        `Merge ${info.count} roof pieces (${info.heights.join(', ')} m)`,
        info.on && enabled,
        (checked) => {
          compose.groupOn.set(group.id, checked);
          composeRefresh();
        },
        !enabled,
        !enabled && !compose.flat ? info.reason : '',
      );
      if (enabled && info.on) {
        row.appendChild(
          composeChips(info.heights, info.height, (value) => {
            compose.groupHeight.set(group.id, value);
            composeRefresh();
          }),
        );
      }
      row.addEventListener('mouseenter', () => {
        compose.focus = group.id;
      });
      row.addEventListener('mouseleave', () => {
        compose.focus = null;
      });
      panel.appendChild(row);
    });

    if (plan && plan.buildings.length) {
      heading('Result');
      plan.buildings.forEach((building, index) => {
        const box = make('div', { margin: '2px 0 6px' });
        box.appendChild(
          make('div', { color: '#9ae59a' }, `Building ${plan.buildings.length > 1 ? index + 1 : ''}: outline ${building.outline.tags.height ? `${building.outline.tags.height} m` : 'no height'}${building.parts.length || building.ground ? ' (tallest part included)' : ''}`.replace('Building :', 'Building:')),
        );
        const rows = [...(building.ground ? [building.ground] : []), ...building.parts];
        rows.forEach((row) => {
          const label = row.role === 'ground' ? 'ground' : row.role === 'base' ? 'base' : row.item.virtual ? 'merged' : row.item.code;
          const from = row.tags.min_height ? ` from ${row.tags.min_height}` : '';
          box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, `${label}: ${row.tags.height ? `${row.tags.height} m` : 'n/a'}${from} · ${row.tags['building:part']}`));
        });
        if (building.flat) box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, 'no parts'));
        const filled = Object.entries(building.outline.tags).filter(([key]) => FILL_KEYS.includes(key) || key === 'source');
        if (filled.length) box.appendChild(make('div', { marginLeft: '10px', color: '#ddd' }, filled.map(([key, value]) => `${key.replace('addr:', '')}=${value}`).join(' · ')));
        panel.appendChild(box);
      });
      if (plan.ignored.length) {
        panel.appendChild(make('div', { color: '#aaa', fontSize: '12px' }, `Left out: ${plan.ignored.length} footprint${plan.ignored.length === 1 ? '' : 's'}`));
      }
    }

    const main = plan && plan.buildings.find((building) => building.main && building.existing);
    if (main) {
      heading('Building already here');
      main.options.forEach((option) => {
        const row = make('label', { display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 0', opacity: option.enabled ? '1' : '0.5' });
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'building-picker-existing';
        radio.checked = main.existing.action === option.value;
        radio.disabled = !option.enabled;
        radio.addEventListener('change', () => {
          compose.existingAction = option.value;
          composeRefresh();
        });
        row.append(radio, make('span', null, option.label));
        if (!option.enabled && option.reason) row.appendChild(make('span', { color: '#ffb340', fontSize: '12px' }, option.reason));
        panel.appendChild(row);
      });
      if (main.existing.action === 'update' && main.existing.olds.length) {
        panel.appendChild(
          css(
            composeCheckbox(`Remove its ${main.existing.olds.length} old part${main.existing.olds.length === 1 ? '' : 's'}`, main.existing.removeParts, (checked) => {
              compose.removeParts = checked;
              composeRefresh();
            }, compose.flat, compose.flat ? 'always, without parts' : ''),
            { marginLeft: '16px' },
          ),
        );
      }
    }

    const withAddress = plan && plan.buildings.find((building) => building.address);
    heading('Address and name');
    if (!withAddress) {
      panel.appendChild(make('div', { color: '#aaa', fontSize: '12px' }, 'The cadastre has no address for these footprints.'));
    } else {
      const record = withAddress.address;
      const labels = [
        ['street', 'Street', record.street],
        ['number', 'Number', record.number],
        ['suburb', 'Suburb', record.suburb],
        ['city', 'City', `${CONFIG.city}${CONFIG.state ? `, ${CONFIG.state}` : ''}`],
        ['postcode', 'Postcode', record.postcode],
        ['levels', 'Floors', record.levels],
        ['name', 'Name', record.name],
      ];
      const grid = make('div', { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '10px' });
      labels.forEach(([key, label, value]) => {
        if (!value) return;
        grid.appendChild(
          composeCheckbox(`${label}: ${value}`, Boolean(compose.fields[key]), (checked) => {
            compose.fields[key] = checked;
            composeRefresh();
          }),
        );
      });
      panel.appendChild(grid);
      const taken = withAddress.existing && withAddress.existing.way ? (withAddress.existing.relation || withAddress.existing.way).tags : null;
      if (taken) {
        const clash = Object.entries(withAddress.outline.tags).filter(([key, value]) => FILL_KEYS.includes(key) && taken[key] && taken[key] !== value).map(([key]) => key);
        if (clash.length) panel.appendChild(make('div', { color: '#ffb340', fontSize: '12px' }, `The building here already has a different ${clash.join(', ')}. It is kept.`));
      }
    }

    if (plan) plan.notes.forEach((note) => panel.appendChild(make('div', { color: '#ffb340', margin: '6px 0' }, note)));
    const buttons = make('div', { display: 'flex', gap: '6px', marginTop: '10px' });
    const apply = make('button', { padding: '5px 12px', border: '0', borderRadius: '4px', background: '#0a84ff', color: '#fff', cursor: 'pointer', opacity: plan && plan.ok ? '1' : '0.4' }, 'Apply');
    apply.disabled = !(plan && plan.ok);
    apply.addEventListener('click', () => composeApply());
    const cancel = make('button', { padding: '5px 12px', border: '0', borderRadius: '4px', background: '#555', color: '#fff', cursor: 'pointer' }, 'Cancel');
    cancel.addEventListener('click', composeClose);
    buttons.append(apply, cancel);
    panel.appendChild(buttons);
    if (!compose.checked) {
      compose.checked = true;
      composeSelfCheck();
    }
  }

  function composeDraw() {
    compose.frame = 0;
    const ctx = getContext();
    if (!ctx || !compose.svg) return;
    if (!compose.open) {
      compose.svg.style.display = 'none';
      return;
    }
    const rect = mapNodeOf(ctx).getBoundingClientRect();
    css(compose.svg, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, display: 'block' });
    const svg = compose.svg;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const points = (ring) => ring.map((p) => ctx.project(p).map((v) => v.toFixed(1)).join(',')).join(' ');
    const polygon = (ring, color, width, fill, dash) => {
      const node = document.createElementNS(SVG_NS, 'polygon');
      node.setAttribute('points', points(ring));
      node.setAttribute('fill', color);
      node.setAttribute('fill-opacity', String(fill));
      node.setAttribute('stroke', color);
      node.setAttribute('stroke-width', String(width));
      node.setAttribute('stroke-linejoin', 'round');
      if (dash) node.setAttribute('stroke-dasharray', dash);
      svg.appendChild(node);
    };
    const label = (ring, text) => {
      const open = ring.slice(0, -1);
      const centre = [open.reduce((sum, p) => sum + p[0], 0) / open.length, open.reduce((sum, p) => sum + p[1], 0) / open.length];
      const [x, y] = ctx.project(centre);
      const node = document.createElementNS(SVG_NS, 'text');
      node.setAttribute('x', x.toFixed(1));
      node.setAttribute('y', y.toFixed(1));
      node.setAttribute('text-anchor', 'middle');
      node.setAttribute('font-size', '12');
      node.setAttribute('font-family', 'sans-serif');
      node.setAttribute('fill', '#fff');
      node.setAttribute('stroke', '#000');
      node.setAttribute('stroke-width', '3');
      node.setAttribute('paint-order', 'stroke');
      node.textContent = text;
      svg.appendChild(node);
    };
    const plan = compose.plan;
    const used = new Set();
    if (plan) {
      plan.buildings.forEach((building) => {
        const existing = building.existing;
        if (existing && existing.action !== 'create' && existing.action !== 'parts' && existing.action !== 'tags') {
          polygon(existing.ring, '#ff453a', 3, 0.08, '7 5');
          if (existing.removeParts) existing.olds.forEach((old) => polygon(ctx.graph().childNodes(old).map((n) => n.loc), '#ff453a', 2, 0.08, '4 4'));
        }
      });
      plan.ignored.forEach((item) => polygon(item.ring, '#9a9a9a', 1.5, 0.05, '4 4'));
      let color = 0;
      plan.buildings.forEach((building) => {
        const rows = [...(building.ground ? [building.ground] : []), ...building.parts];
        rows.forEach((row) => {
          if (row.item.mergedFrom) row.item.mergedFrom.forEach((member) => used.add(member.key));
          used.add(row.item.key);
          polygon(row.ring, PREVIEW_COLORS[color++ % PREVIEW_COLORS.length], 2, 0.2);
        });
        polygon(building.outline.ring, '#0a84ff', 3.5, building.parts.length ? 0.05 : 0.2);
        (building.outline.holes || []).forEach((hole) => polygon(hole, '#ff9f0a', 2.5, 0.35, '6 3'));
        rows.forEach((row) => label(row.ring, row.tags.height ? `${row.tags.height} m` : 'n/a'));
        if (!rows.length) label(building.outline.ring, building.outline.tags.height ? `${building.outline.tags.height} m` : 'n/a');
      });
    }
    const focused = compose.items.find((item) => item.key === compose.focus) || (compose.groups.find((group) => group.id === compose.focus) || {}).ring;
    const focusRing = focused && focused.ring ? focused.ring : Array.isArray(focused) ? focused : null;
    if (focusRing) polygon(focusRing, '#ffffff', 4, 0.15);
    compose.frame = requestAnimationFrame(composeDraw);
  }

  function composeOnKey(event) {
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

  /** With the panel open, the modifier and a click on a footprint changes its state instead of adding a building. */
  function composeToggleAt(ctx, event) {
    const rect = mapNodeOf(ctx).getBoundingClientRect();
    const loc = ctx.projection.invert([event.clientX - rect.left, event.clientY - rect.top]);
    const hit = compose.items.filter((item) => ringContains(item.ring, loc)).sort((a, b) => a.area - b.area)[0];
    if (!hit) {
      toast('No footprint of this panel here.');
      return;
    }
    const base = compose.bases.find((entry) => entry.item.key === hit.key);
    if (base) {
      const order = ['in', 'apart', 'ignore'];
      const labels = { in: 'in this building', apart: 'a separate building', ignore: 'left out' };
      const next = order[(order.indexOf(compose.mode.get(hit.key)) + 1) % order.length];
      compose.mode.set(hit.key, next);
      toast(`${describe(hit)}: ${labels[next]}.`);
    } else {
      const owner = compose.bases.find((entry) => entry.parts.some((part) => part.key === hit.key));
      if (!owner || compose.mode.get(owner.item.key) === 'ignore') {
        toast('The base of this footprint is left out.');
        return;
      }
      if (compose.split.has(hit.key)) {
        compose.split.delete(hit.key);
        toast(`${describe(hit)}: back to a part.`);
      } else if (compose.include.has(hit.key)) {
        compose.include.delete(hit.key);
        toast(`${describe(hit)}: left out.`);
      } else {
        compose.include.add(hit.key);
        toast(`${describe(hit)}: included.`);
      }
    }
    composeRefresh();
  }

  /** Alt + right click on the map: opens the compose panel for the footprints there. */
  async function onContextMenu(event) {
    const ctx = getContext();
    if (!ctx || !isChoiceGesture(ctx, event)) return;
    swallow(event);
    if (busy) return;
    hidePreview();
    const rect = mapNodeOf(ctx).getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const loc = ctx.projection.invert([x, y]);
    const radius = Math.min(Math.max(CONFIG.searchRadiusPx * metersPerPixel(ctx, x, y), 0.5), CONFIG.maxRadiusMeters);
    busy = true;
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
      toast(`Request failed: ${err.message}`);
    } finally {
      busy = false;
      hover.cache = null;
    }
  }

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
})();
