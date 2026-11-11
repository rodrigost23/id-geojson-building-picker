// ==UserScript==
// @name         iD building picker (Rio edificacoes)
// @namespace    id-geojson-building-picker
// @version      0.10.1
// @updateURL    https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @downloadURL  https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @description  Hold Alt over a building in iD or Rapid to preview its footprint from the Rio de Janeiro buildings service, then click to add it. A footprint inside an existing building becomes a building:part of it, tiers on top become parts, and new vertices connect to nodes and edges already there. Alt+Ctrl+click always creates a new building. Alt+right click opens the editor's own context menu to add one footprint at a time.
// @match        https://www.openstreetmap.org/id*
// @match        https://ideditor.netlify.app/*
// @match        https://ideditor-release.netlify.app/*
// @match        https://rapideditor.org/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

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
    return tags;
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
      outFields: `FID,${CONFIG.heightProperty},${CONFIG.typeProperty}`,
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

  function choosePrimary(pool, all) {
    return pool.find((c) => !isBase(c, all)) || pool[0];
  }

  function overlappingParts(primary, candidates) {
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
      g = g.replace(way.update({ nodes: nodeIds.concat(nodeIds[0]), tags }));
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
  function outlineTags(props) {
    const typed = CONFIG.typeTags[typeCode(props)];
    const tags = { ...(typed && typed.building ? typed : CONFIG.baseTags) };
    const height = heightValue(props);
    if (height) tags.height = height;
    return tags;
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
  function classify(ctx, loc, primary, forceNew) {
    if (forceNew) return { kind: 'create' };
    const found = findExistingBuilding(ctx, representativePoints(primary, loc));
    if (!found) return { kind: 'create' };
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
        ? { 'building:part': 'yes', height: String(outline.tags.height) }
        : !hasPartsInside(ctx, outline, ring)
          ? { 'building:part': 'yes' }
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
      const action = replaceGeometryAction(ctx, plan.outline, primary, false, null, old.map((part) => part.id));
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
      const built = newBuildingActions(ctx, primary, outlineTags(primary.props));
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

  async function onClick(event) {
    const ctx = getContext();
    if (!ctx || !shouldHandle(ctx, event)) return;
    swallow(event);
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
      const candidates = await fetchCandidates(loc, CONFIG.maxRadiusMeters);
      const nearby = candidates.filter((c) => c.distance <= radius + 0.05);
      if (!nearby.length) {
        toast('No building footprint near this point.');
        return;
      }
      const primary = choosePrimary(nearby, candidates);
      ctx.batch(() => addFootprint(ctx, loc, primary, candidates, Boolean(event[CONFIG.forceNewKey])));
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

  function ensurePreviewElements() {
    if (hover.svg) return;
    const style = document.createElement('style');
    style.textContent =
      'html.building-picker-armed, html.building-picker-armed * { cursor: copy !important; }';
    document.head.appendChild(style);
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
        const list = await fetchCandidates(loc, CONFIG.maxRadiusMeters);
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
      target.text = `${describe(primary)}\n${previewAction(ctx, target)}`;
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
    if (menuState) return;
    hover.inMap = overMap(ctx, event.target);
    if (event[CONFIG.modifierKey] && hover.inMap && !busy) {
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

  // Alt + right click. The footprints under the cursor are listed in the editor's own
  // context menu, so each one can be added alone. Hovering an item outlines it on the map.

  const MENU_PREFIX = 'building-picker-';
  const MENU_MAX_ITEMS = 12;
  let menuState = null;

  const MENU_ICONS = {
    default: ['maki-building'],
    set: ['roentgen-building_container', 'maki-building'],
    plain: ['maki-building-alt1', 'maki-building'],
    part: ['fas-puzzle-piece', 'fas-cube', 'maki-building-alt1'],
    single: ['maki-square-stroked', 'maki-building'],
    joined: ['temaki-row_houses', 'maki-building'],
    two: ['iD-operation-split', 'rapid-operation-split', 'maki-building'],
    replace: ['iD-operation-reverse', 'rapid-operation-reverse', 'maki-building'],
  };

  /** Each menu entry gets the editor's own icon for its kind, with the plus sign as a last resort. */
  function setMenuIcons(kinds) {
    const old = document.getElementById('building-picker-icons');
    if (old) old.remove();
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.id = 'building-picker-icons';
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;';
    kinds.forEach((kind, i) => {
      const target = (MENU_ICONS[kind] || []).find((id) => document.getElementById(id));
      ['iD-operation-', 'rapid-operation-'].forEach((prefix) => {
        const symbol = document.createElementNS(SVG_NS, 'symbol');
        symbol.id = `${prefix}${MENU_PREFIX}${i}`;
        symbol.setAttribute('viewBox', '0 0 20 20');
        if (target) {
          const use = document.createElementNS(SVG_NS, 'use');
          use.setAttribute('href', `#${target}`);
          use.setAttribute('width', '20');
          use.setAttribute('height', '20');
          symbol.appendChild(use);
        } else {
          const path = document.createElementNS(SVG_NS, 'path');
          path.setAttribute('d', 'M9 4h2v5h5v2h-5v5H9v-5H4V9h5z');
          path.setAttribute('fill', 'currentColor');
          symbol.appendChild(path);
        }
        svg.appendChild(symbol);
      });
    });
    document.body.appendChild(svg);
  }

  /**
   * Menu entry title. iD renders it by calling it on a selection, Rapid reads it as a
   * string, so it is a function that also behaves as its own text.
   */
  function menuTitle(label) {
    const title = (selection) => {
      if (selection && typeof selection.text === 'function') selection.text(label);
      return label;
    };
    title.toString = () => label;
    Object.defineProperty(title, 'length', { value: label.length });
    return title;
  }

  function menuOperation(index, title, tooltip, run) {
    const operation = () => run();
    operation.id = `${MENU_PREFIX}${index}`;
    operation.title = menuTitle(title);
    operation.keys = [];
    operation.tooltip = () => tooltip;
    operation.annotation = () => title;
    operation.disabled = () => false;
    operation.available = () => true;
    return operation;
  }

  function closeChoiceMenu() {
    if (!menuState) return;
    const state = menuState;
    menuState = null;
    document.removeEventListener('pointerdown', state.onOutside, true);
    document.removeEventListener('keydown', state.onEscape, true);
    hidePreviewShapes();
    const ctx = getContext();
    if (ctx) ctx.closeMenu();
  }

  function outlineOnMap(shapes, text) {
    ensurePreviewElements();
    hover.target = { ...shapes, text: '' };
    cancelAnimationFrame(hover.frame);
    drawPreview();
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

  function planText(ctx, loc, candidate) {
    const plan = classify(ctx, loc, candidate, false);
    if (plan.kind === 'container') return 'Added as a part of the building here.';
    if (plan.kind === 'update') return 'Updates the outline of the building here.';
    if (plan.inside) return 'Creates a new building. The smaller building inside it stays as it is.';
    return 'Creates a new building.';
  }

  /** Pairs of neighbouring footprints that can be one building with a part for each. */
  function joinedEntries(ctx, loc, nearby, candidates) {
    const lowest = nearby.filter(
      (item) => !nearby.some((other) => stackAbove(other, candidates).some((above) => above.key === item.key)),
    );
    const entries = [];
    for (let i = 0; i < lowest.length; i++) {
      for (let j = i + 1; j < lowest.length && entries.length < 4; j++) {
        const [first, second] = [lowest[i], lowest[j]];
        const ring = ringUnion(first.ring, second.ring);
        if (!ring || classify(ctx, loc, first, false).kind !== 'create' || classify(ctx, loc, second, false).kind !== 'create') continue;
        const heights = [first, second].map((item) => heightValue(item.props) || 'n/a');
        entries.push({
          shapes: { primary: { ring }, parts: [first, second] },
          text: '',
          variant: {
            title: `${heights.join(' + ')} m · ${first.code} + ${second.code} (joined)`,
            tooltip: `${describe(first)} and ${describe(second)}. One building around both, with a part for each footprint and for what stands on it.`,
            icon: 'joined',
            run: () => addAsGroup(ctx, [first, second], candidates),
          },
        });
      }
    }
    return entries;
  }

  async function onContextMenu(event) {
    const ctx = getContext();
    if (!ctx || !isChoiceGesture(ctx, event)) return;
    swallow(event);
    if (busy) return;
    hidePreview();
    closeChoiceMenu();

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
      const candidates = await fetchCandidates(loc, CONFIG.maxRadiusMeters);
      const nearby = candidates.filter((c) => c.distance <= radius + 0.05);
      if (!nearby.length) {
        toast('No building footprint near this point.');
        return;
      }
      const primary = choosePrimary(nearby, candidates);
      const everything = { primary, parts: overlappingParts(primary, candidates) };
      const ordered = [...nearby]
        .sort((a, b) => (Math.abs(heightOf(a) - heightOf(b)) > 0.05 ? heightOf(a) - heightOf(b) : b.area - a.area))
        .slice(0, MENU_MAX_ITEMS);
      const finish = (fn) => () => {
        closeChoiceMenu();
        ctx.batch(fn);
      };
      const entries = [
        {
          shapes: everything,
          text: describe(primary),
          operation: menuOperation(
            0,
            'Default',
            `${describe(primary)} and the parts on it. Same as Alt+click.`,
            finish(() => addFootprint(ctx, loc, primary, candidates, false)),
          ),
        },
        ...ordered.flatMap((candidate) => {
          const height = heightValue(candidate.props);
          const above = stackAbove(candidate, candidates);
          const base = `${height ? `${height} m` : 'n/a'} · ${candidate.code}${above.length ? ` + ${above.length}` : ''}`;
          const list = above.length ? ` With ${above.map(describe).join('; ')} on it.` : '';
          const facts = `${describe(candidate)}, ${Math.round(candidate.area)} m².${list}`;
          const plan = classify(ctx, loc, candidate, false);
          const shapes = { primary: candidate, parts: above };
          const text = above.length ? `${describe(candidate)} + ${above.length}` : describe(candidate);
          const existingRing = plan.outline ? ctx.graph().childNodes(plan.outline).map((node) => node.loc) : null;
          const variants = [
            {
              title: plan.kind === 'container' ? `${base} (part)` : base,
              tooltip: `${facts} ${planText(ctx, loc, candidate)}`,
              icon: plan.kind === 'container' ? 'part' : above.length ? 'set' : 'plain',
              shapes: plan.kind === 'container' && existingRing ? { ...shapes, keep: existingRing } : shapes,
              run: () => addFootprint(ctx, loc, candidate, candidates, false, above),
            },
          ];
          const sameAsDefault =
            candidate.key === primary.key &&
            plan.kind !== 'container' &&
            plan.kind !== 'conflict' &&
            above.length === overlappingParts(primary, candidates).length;
          if (sameAsDefault) variants.pop();
          const rest = above.length === 1 && plan.kind === 'create' ? ringDifference(candidate.ring, above[0].ring) : null;
          if (rest) {
            variants.push({
              title: `${heightValue(candidate.props) || 'n/a'} + ${heightValue(above[0].props) || 'n/a'} m · ${candidate.code} (2 buildings)`,
              tooltip: `${facts} Two buildings side by side, one for the footprint and one for the part on its edge, without parts.`,
              icon: 'two',
              shapes: { primary: { ring: rest }, parts: above },
              run: () => addAsTwoBuildings(ctx, candidate, above[0]),
            });
          }
          if (above.length) {
            const tallest = Math.max(heightOf(candidate), ...above.map(heightOf));
            variants.push({
              title: `${Math.round(tallest * 10) / 10} m · ${candidate.code} (single)`,
              tooltip: `${facts} One building without parts, as tall as the tallest of them.`,
              icon: 'single',
              shapes: { primary: candidate, parts: [], replaced: plan.outline && plan.kind !== 'update' ? existingRing : null },
              run: () => addFootprint(ctx, loc, candidate, candidates, false, above, false, true),
            });
          }
          const oldParts = plan.outline ? partsInside(ctx, plan.outline).length : 0;
          if (plan.kind === 'container' || plan.kind === 'conflict' || (plan.kind === 'update' && oldParts)) {
            variants.push({
              title: `${base} (replace)`,
              tooltip:
                `${facts} Replaces the building here with this footprint: its outline takes the new shape` +
                `${oldParts ? ` and its ${oldParts} part(s) are removed` : ''}.`,
              icon: 'replace',
              shapes: { ...shapes, replaced: existingRing },
              run: () => addFootprint(ctx, loc, candidate, candidates, false, above, true),
            });
          }
          return variants.map((variant) => ({
            shapes: variant.shapes || shapes,
            text,
            variant,
          }));
        }),
        ...joinedEntries(ctx, loc, nearby, candidates),
      ];

      entries.forEach((entry, i) => {
        if (entry.variant) {
          entry.operation = menuOperation(i, entry.variant.title, entry.variant.tooltip, finish(entry.variant.run));
        }
      });
      setMenuIcons(entries.map((entry) => (entry.variant ? entry.variant.icon : 'default')));
      menuState = {
        onOutside: (e) => {
          if (!(e.target instanceof Element) || !e.target.closest('.edit-menu')) closeChoiceMenu();
        },
        onEscape: (e) => {
          if (e.key === 'Escape') closeChoiceMenu();
        },
      };
      document.addEventListener('pointerdown', menuState.onOutside, true);
      document.addEventListener('keydown', menuState.onEscape, true);
      ctx.showMenu([x, y], loc, entries.map((entry) => entry.operation));
      entries.forEach((entry) => {
        const item = document.querySelector(`.edit-menu-item-${entry.operation.id}`);
        if (!item) return;
        item.addEventListener('mouseenter', () => outlineOnMap(entry.shapes, entry.text));
        item.addEventListener('mouseleave', () => hidePreviewShapes());
      });
    } catch (err) {
      console.error('[building-picker]', err);
      toast(`Request failed: ${err.message}`);
    } finally {
      busy = false;
      hover.cache = null;
    }
  }

  // Pick mode: a panel to choose which footprints go and how they are mapped, with the
  // final result previewed on the map before anything is applied.

  const STRUCTURES = [
    ['parts', 'One building with parts'],
    ['single', 'One building, no parts'],
    ['separate', 'Separate buildings'],
  ];

  const picker = {
    on: false,
    loc: null,
    candidates: [],
    items: [],
    checked: new Set(),
    structure: 'parts',
    replace: true,
    focus: null,
    layout: null,
    button: null,
    panel: null,
    svg: null,
    frame: 0,
    down: null,
    armed: false,
    busy: false,
  };

  function pickerInPanel(event) {
    return event.target instanceof Element && Boolean(event.target.closest('#building-picker-panel, #building-picker-toggle'));
  }

  function pickerSelected() {
    return picker.items.filter((item) => picker.checked.has(item.key));
  }

  /** The selected footprints that nothing selected stands below. */
  function pickerLowest(selected) {
    return selected.filter(
      (item) => !selected.some((other) => other.key !== item.key && stackAbove(other, selected).some((above) => above.key === item.key)),
    );
  }

  /** What would be mapped for the current choices: shapes to draw and what to apply. */
  function pickerLayout(ctx) {
    const selected = pickerSelected();
    const result = { selected, shapes: [], notes: [], ok: false, summary: '', existing: null, removable: 0, lowest: [] };
    if (!selected.length) {
      result.notes.push('Select at least one footprint.');
      return result;
    }
    const lowest = pickerLowest(selected);
    result.lowest = lowest;
    const unionOf = (items) => {
      let ring = items[0].ring;
      for (const item of items.slice(1)) ring = ring && ringUnion(ring, item.ring);
      return ring;
    };
    const tallest = Math.max(...selected.map(heightOf));
    const tag = (item) => {
      const height = heightValue(item.props);
      const support = supportOf(item, selected);
      return `${height ? `${height} m` : 'n/a'}${support && heightOf(support) >= 0.5 ? ` from ${roundedHeight(support)}` : ''}`;
    };

    const plain = (item) => `${heightValue(item.props) || 'n/a'} m`;
    if (lowest.length === 1) {
      const plan = classify(ctx, picker.loc, lowest[0], false);
      if (plan.outline) {
        result.existing = { kind: plan.kind, ring: ctx.graph().childNodes(plan.outline).map((node) => node.loc) };
        result.removable = partsInside(ctx, plan.outline).length;
      }
    }

    if (picker.structure === 'separate') {
      let count = 0;
      for (const base of lowest) {
        const tiers = stackAbove(base, selected);
        if (tiers.length > 1) {
          result.notes.push('More than one part on a footprint: choose "with parts" or "no parts".');
          return result;
        }
        if (tiers.length === 1) {
          const rest = ringDifference(base.ring, tiers[0].ring);
          if (!rest) {
            result.notes.push('The part is not against the edge, so it cannot be a separate building.');
            return result;
          }
          result.shapes.push({ role: 'building', ring: rest, label: plain(base) }, { role: 'building', ring: tiers[0].ring, label: plain(tiers[0]) });
          count += 2;
        } else {
          result.shapes.push({ role: 'building', ring: base.ring, label: plain(base) });
          count += 1;
        }
      }
      result.summary = `${count} building${count === 1 ? '' : 's'}`;
      result.ok = true;
      return result;
    }

    const outline = lowest.length === 1 ? lowest[0].ring : unionOf(lowest);
    if (!outline) {
      result.notes.push('The footprints do not share a wall, so they cannot have one outline.');
      return result;
    }
    result.shapes.push({ role: 'outline', ring: outline, label: `${Math.round(tallest * 10) / 10} m` });
    if (picker.structure === 'parts' && selected.length > 1) {
      selected.forEach((item) => result.shapes.push({ role: 'part', ring: item.ring, label: tag(item) }));
      result.summary = `1 building, ${selected.length} parts`;
    } else {
      result.summary = '1 building';
    }
    result.ok = true;
    return result;
  }

  function pickerApply(given) {
    const ctx = given || getContext();
    if (!ctx || !picker.layout || !picker.layout.ok) return;
    const { selected, lowest, existing } = picker.layout;
    const replace = Boolean(existing) && picker.replace;
    const candidates = picker.candidates;
    ctx.batch(() => {
      if (picker.structure === 'separate') {
        lowest.forEach((base) => {
          const tiers = stackAbove(base, selected);
          if (tiers.length === 1) addAsTwoBuildings(ctx, base, tiers[0]);
          else addFootprint(ctx, picker.loc, base, candidates, false, [], replace);
        });
        return;
      }
      const flat = picker.structure === 'single';
      if (lowest.length === 1) {
        const tiers = selected.filter((item) => item.key !== lowest[0].key);
        addFootprint(ctx, picker.loc, lowest[0], candidates, false, tiers, replace, flat);
      } else {
        addAsGroup(ctx, lowest, selected, flat);
      }
    });
    pickerClearSet();
  }

  function pickerClearSet() {
    picker.items = [];
    picker.checked = new Set();
    picker.layout = null;
    picker.focus = null;
    pickerRender();
    pickerDrawOnce();
  }

  async function pickerLoad(ctx, x, y) {
    if (picker.busy) return;
    picker.busy = true;
    try {
      const loc = ctx.projection.invert([x, y]);
      const radius = Math.min(Math.max(CONFIG.searchRadiusPx * metersPerPixel(ctx, x, y), 0.5), CONFIG.maxRadiusMeters);
      const candidates = await fetchCandidates(loc, CONFIG.maxRadiusMeters);
      const nearby = candidates.filter((c) => c.distance <= radius + 0.05);
      if (!nearby.length) {
        toast('No building footprint near this point.');
        return;
      }
      const primary = choosePrimary(nearby, candidates);
      const preset = [primary, ...overlappingParts(primary, candidates)];
      const related = candidates.filter((c) => nearby.some((n) => boundsOverlap(n.bounds, c.bounds)));
      const items = [...preset];
      related.forEach((item) => {
        if (!items.some((known) => known.key === item.key)) items.push(item);
      });
      picker.items = items
        .slice(0, 14)
        .sort((a, b) => (Math.abs(heightOf(a) - heightOf(b)) > 0.05 ? heightOf(a) - heightOf(b) : b.area - a.area));
      picker.checked = new Set(preset.map((item) => item.key));
      picker.loc = loc;
      picker.candidates = candidates;
      picker.structure = 'parts';
      picker.replace = true;
      pickerRefresh();
    } catch (err) {
      console.error('[building-picker]', err);
      toast(`Request failed: ${err.message}`);
    } finally {
      picker.busy = false;
    }
  }

  function pickerRefresh() {
    const ctx = getContext();
    picker.layout = ctx && picker.items.length ? pickerLayout(ctx) : null;
    pickerRender();
    pickerDrawOnce();
  }

  function pickerEnsureUi() {
    if (picker.panel) return;
    const style = document.createElement('style');
    style.textContent =
      '#building-picker-toggle{position:fixed;z-index:99996;padding:6px 10px;border:0;border-radius:4px;background:#222;color:#fff;font:13px sans-serif;cursor:pointer;opacity:.9}' +
      '#building-picker-toggle.on{background:#0a84ff}' +
      '#building-picker-panel{position:fixed;z-index:99996;width:290px;max-height:62vh;overflow:auto;padding:10px;border-radius:6px;background:rgba(24,24,24,.94);color:#fff;font:13px/1.4 sans-serif;display:none}' +
      '#building-picker-panel label{display:flex;gap:6px;align-items:center;padding:2px 0;cursor:pointer}' +
      '#building-picker-panel .bp-row:hover{background:rgba(255,255,255,.1)}' +
      '#building-picker-panel .bp-head{font-weight:bold;margin:8px 0 2px}' +
      '#building-picker-panel .bp-note{color:#ffb340;margin:4px 0}' +
      '#building-picker-panel .bp-sum{margin:8px 0;color:#9ae59a}' +
      '#building-picker-panel button{margin-right:6px;padding:5px 10px;border:0;border-radius:4px;background:#0a84ff;color:#fff;cursor:pointer}' +
      '#building-picker-panel button.alt{background:#555}' +
      '#building-picker-panel button:disabled{opacity:.4;cursor:default}' +
      'html.building-picker-mode .main-map, html.building-picker-mode .main-map *{cursor:crosshair !important}';
    document.head.appendChild(style);
    picker.button = document.createElement('button');
    picker.button.id = 'building-picker-toggle';
    picker.button.textContent = 'Building picker';
    picker.button.addEventListener('click', () => pickerSetMode(!picker.on));
    document.body.appendChild(picker.button);
    picker.panel = document.createElement('div');
    picker.panel.id = 'building-picker-panel';
    document.body.appendChild(picker.panel);
    picker.svg = document.createElementNS(SVG_NS, 'svg');
    picker.svg.id = 'building-picker-overlay';
    picker.svg.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;z-index:99989;pointer-events:none;display:none;';
    document.body.appendChild(picker.svg);
  }

  function pickerPlace() {
    const ctx = getContext();
    if (!ctx || !picker.button) return;
    // The map canvas can be larger than the visible area (Rapid overscans it), so use the wrapper when there is one.
    const wrapper = document.querySelector('.main-map');
    const rect = (wrapper || mapNodeOf(ctx)).getBoundingClientRect();
    const left = Math.max(rect.left, 0) + 10;
    const top = Math.max(rect.top, 0) + 10;
    picker.button.style.left = `${left}px`;
    picker.button.style.top = `${top}px`;
    picker.panel.style.left = `${left}px`;
    picker.panel.style.top = `${top + 38}px`;
  }

  function pickerSetMode(on) {
    pickerEnsureUi();
    picker.on = on;
    picker.button.classList.toggle('on', on);
    picker.button.textContent = on ? 'Building picker: on' : 'Building picker';
    document.documentElement.classList.toggle('building-picker-mode', on);
    if (on) {
      hidePreview();
      toast('Building picker on. Click a building to choose its footprints. Shift+click toggles one. Esc leaves.');
    } else {
      pickerClearSet();
    }
    pickerPlace();
    pickerRender();
  }

  function pickerRender() {
    if (!picker.panel) return;
    const panel = picker.panel;
    if (!picker.on || !picker.items.length) {
      panel.style.display = 'none';
      return;
    }
    pickerPlace();
    panel.style.display = 'block';
    panel.textContent = '';
    const layout = picker.layout;
    const add = (tagName, className, text) => {
      const node = document.createElement(tagName);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      panel.appendChild(node);
      return node;
    };
    add('div', 'bp-head', 'Footprints');
    picker.items.forEach((item, index) => {
      const row = document.createElement('label');
      row.className = 'bp-row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = picker.checked.has(item.key);
      box.addEventListener('change', () => {
        if (box.checked) picker.checked.add(item.key);
        else picker.checked.delete(item.key);
        pickerRefresh();
      });
      const swatch = document.createElement('span');
      swatch.style.cssText = `width:10px;height:10px;border-radius:2px;background:${PREVIEW_COLORS[index % PREVIEW_COLORS.length]}`;
      const height = heightValue(item.props);
      const text = document.createElement('span');
      text.textContent = `${height ? `${height} m` : 'n/a'} · ${item.code} · ${Math.round(item.area)} m²`;
      row.append(box, swatch, text);
      row.addEventListener('mouseenter', () => {
        picker.focus = item.key;
        pickerDrawOnce();
      });
      row.addEventListener('mouseleave', () => {
        picker.focus = null;
        pickerDrawOnce();
      });
      panel.appendChild(row);
    });
    add('div', 'bp-head', 'Result');
    STRUCTURES.forEach(([value, label]) => {
      const row = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'building-picker-structure';
      radio.checked = picker.structure === value;
      radio.addEventListener('change', () => {
        picker.structure = value;
        pickerRefresh();
      });
      const text = document.createElement('span');
      text.textContent = label;
      row.append(radio, text);
      panel.appendChild(row);
    });
    if (layout && layout.existing) {
      const row = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = picker.replace;
      box.addEventListener('change', () => {
        picker.replace = box.checked;
        pickerRefresh();
      });
      const text = document.createElement('span');
      text.textContent = `Replace the building here${layout.removable ? ` (removes ${layout.removable} part${layout.removable === 1 ? '' : 's'})` : ''}`;
      row.append(box, text);
      panel.appendChild(row);
    }
    if (layout) layout.notes.forEach((note) => add('div', 'bp-note', note));
    if (layout && layout.ok) add('div', 'bp-sum', layout.summary);
    const buttons = add('div');
    const apply = document.createElement('button');
    apply.textContent = 'Apply';
    apply.disabled = !(layout && layout.ok);
    apply.addEventListener('click', () => pickerApply());
    const clear = document.createElement('button');
    clear.className = 'alt';
    clear.textContent = 'Clear';
    clear.addEventListener('click', pickerClearSet);
    buttons.append(apply, clear);
  }

  function pickerDrawOnce() {
    cancelAnimationFrame(picker.frame);
    picker.frame = 0;
    pickerDraw();
  }

  function pickerDraw() {
    picker.frame = 0;
    const ctx = getContext();
    if (!ctx || !picker.svg) return;
    if (!picker.on || !picker.items.length) {
      picker.svg.style.display = 'none';
      return;
    }
    const rect = mapNodeOf(ctx).getBoundingClientRect();
    Object.assign(picker.svg.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, display: 'block' });
    while (picker.svg.firstChild) picker.svg.removeChild(picker.svg.firstChild);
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
      picker.svg.appendChild(node);
    };
    const label = (ring, text) => {
      const open = ring.slice(0, -1);
      const centre = [open.reduce((s, p) => s + p[0], 0) / open.length, open.reduce((s, p) => s + p[1], 0) / open.length];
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
      picker.svg.appendChild(node);
    };
    picker.items.filter((item) => !picker.checked.has(item.key)).forEach((item) => polygon(item.ring, '#9a9a9a', 1.5, 0.05, '4 4'));
    const layout = picker.layout;
    if (layout && layout.existing && picker.replace) polygon(layout.existing.ring, '#ff453a', 3, 0.1, '7 5');
    if (layout) {
      const order = { building: 0, part: 1, outline: 2 };
      let part = 0;
      [...layout.shapes].sort((a, b) => order[a.role] - order[b.role]).forEach((shape) => {
        if (shape.role === 'outline') polygon(shape.ring, '#0a84ff', 3.5, 0.1);
        else if (shape.role === 'part') polygon(shape.ring, PREVIEW_COLORS[part++ % PREVIEW_COLORS.length], 2, 0.22);
        else polygon(shape.ring, PREVIEW_COLORS[part++ % PREVIEW_COLORS.length], 3, 0.25);
      });
      layout.shapes.forEach((shape) => label(shape.ring, shape.label));
    }
    const focused = picker.items.find((item) => item.key === picker.focus);
    if (focused) polygon(focused.ring, '#ffffff', 4, 0.15);
    picker.frame = requestAnimationFrame(pickerDraw);
  }

  function pickerOnPointer(event) {
    const ctx = getContext();
    if (!ctx || !picker.on || event.altKey || event.ctrlKey || event.metaKey) return;
    const mapNode = mapNodeOf(ctx);
    const inMap = overMap(ctx, event.target) && !pickerInPanel(event);
    if (event.type === 'pointerdown') {
      picker.down = inMap && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
      return;
    }
    if (event.type === 'pointerup') {
      const down = picker.down;
      picker.down = null;
      if (!down || !inMap || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
      picker.armed = true;
      setTimeout(() => (picker.armed = false), 500);
      swallow(event);
      event.stopImmediatePropagation();
      const rect = mapNode.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (event.shiftKey && picker.items.length) {
        const here = ctx.projection.invert([x, y]);
        const hit = picker.items.filter((item) => ringContains(item.ring, here)).sort((a, b) => a.area - b.area)[0];
        if (hit) {
          if (picker.checked.has(hit.key)) picker.checked.delete(hit.key);
          else picker.checked.add(hit.key);
          pickerRefresh();
        }
      } else {
        pickerLoad(ctx, x, y);
      }
      return;
    }
    if (picker.armed && (event.type === 'mouseup' || event.type === 'click')) {
      swallow(event);
      event.stopImmediatePropagation();
      if (event.type === 'click') picker.armed = false;
    }
  }

  function pickerOnKey(event) {
    if (!picker.on) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (picker.items.length) pickerClearSet();
      else pickerSetMode(false);
    } else if (event.key === 'Enter' && picker.layout && picker.layout.ok && !(event.target instanceof Element && event.target.closest('button'))) {
      event.preventDefault();
      pickerApply();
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
    ['pointerdown', 'pointerup', 'mouseup', 'click'].forEach((type) => document.addEventListener(type, pickerOnPointer, true));
    document.addEventListener('keydown', pickerOnKey, true);
    pickerEnsureUi();
    pickerPlace();
    window.addEventListener('resize', pickerPlace);
    const wrapper = document.querySelector('.main-map');
    if (wrapper && typeof ResizeObserver === 'function') new ResizeObserver(() => pickerPlace()).observe(wrapper);
    toast('Building picker ready. Hold Alt to preview, click to add. Alt+Ctrl: force a new building. Alt+right click: choose.');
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
      addAsGroup,
      pickerLayout,
      pickerApply,
      picker,
      stackAbove,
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
