// ==UserScript==
// @name         iD building picker (Rio edificacoes)
// @namespace    id-geojson-building-picker
// @version      0.7.1
// @updateURL    https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @downloadURL  https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @description  Hold Alt over a building in iD or Rapid to preview its footprint from the Rio de Janeiro buildings service, then click to add or update it. Overlapping tiers become building:part in the same undo step. Alt+Shift+click only touches the outline. Alt+Ctrl+click always creates a new building.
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
    /** Extra modifier that limits the click to the building outline, without parts. */
    outlineOnlyKey: 'shiftKey',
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
    // Footprints detected as a base or lot (a yard holding taller buildings) are not
    // mapped as buildings and are never added as parts of the buildings standing on them.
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
    return separate.length >= minBodies;
  }

  function choosePrimary(pool, all) {
    return pool.find((c) => !isBase(c, all)) || pool[0];
  }

  function overlappingParts(primary, candidates) {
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

  function newBuildingActions(ctx, candidate, tags) {
    const iD = (ctx && ctx.lib) || window.iD;
    const open = openRing(candidate.ring);
    if (open.length < 3) return null;
    const nodes = open.map((loc) => new iD.osmNode({ loc }));
    const nodeIds = nodes.map((node) => node.id);
    const way = new iD.osmWay({ nodes: nodeIds.concat(nodeIds[0]), tags });
    return {
      actions: [...nodes.map((node) => iD.actionAddEntity(node)), iD.actionAddEntity(way)],
      wayId: way.id,
    };
  }

  /**
   * Replaces the outline of an existing way while keeping its id, tags and nodes
   * that already match the new outline, so shared vertices stay connected.
   * @param {any} ctx
   * @param {any} existing
   * @param {any} candidate
   * @returns {Function | null}
   */
  function replaceGeometryAction(ctx, existing, candidate, skipHeight) {
    const iD = (ctx && ctx.lib) || window.iD;
    const open = openRing(candidate.ring);
    if (open.length < 3) return null;

    const graph = ctx.graph();
    const oldNodes = [];
    const seen = new Set();
    graph.childNodes(existing).forEach((node) => {
      if (!seen.has(node.id)) {
        seen.add(node.id);
        oldNodes.push(node);
      }
    });

    const reused = new Set();
    const created = [];
    const nodeIds = open.map((loc) => {
      const match = oldNodes.find(
        (node) => !reused.has(node.id) && distanceMeters(node.loc, loc) < CONFIG.reuseNodeMeters,
      );
      if (match) {
        reused.add(match.id);
        return match.id;
      }
      const fresh = new iD.osmNode({ loc });
      created.push(fresh);
      return fresh.id;
    });

    const height = heightValue(candidate.props);

    return function (g) {
      created.forEach((node) => {
        g = g.replace(node);
      });
      let way = g.entity(existing.id);
      const tags = { ...way.tags };
      if (height && !tags.height && !skipHeight) tags.height = height;
      g = g.replace(way.update({ nodes: nodeIds.concat(nodeIds[0]), tags }));
      oldNodes.forEach((node) => {
        if (reused.has(node.id)) return;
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

  function shouldHandle(ctx, event) {
    const mapNode = mapNodeOf(ctx);
    return Boolean(
      event[CONFIG.modifierKey] &&
        event.button === 0 &&
        mapNode &&
        event.target instanceof Node &&
        mapNode.contains(event.target),
    );
  }

  function swallow(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function onPointerPhase(event) {
    const ctx = getContext();
    if (ctx && shouldHandle(ctx, event)) swallow(event);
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

  /** The existing building outline that matches the main footprint, if any. */
  function outlineFor(ctx, primary) {
    const found = findExistingBuilding(ctx, representativePoints(primary, primary.ring[0]));
    if (!found) return null;
    const ratio = primary.area / ringArea(found.ring);
    return ratio >= 0.8 && ratio <= 1.25 ? found.way : null;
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

  function addParts(ctx, primary, candidates) {
    const iD = (ctx && ctx.lib) || window.iD;
    const others = overlappingParts(primary, candidates);
    const cluster = [primary, ...others];
    const todo = others.length ? cluster.filter((c) => !isMappedPart(ctx, c)) : [];
    if (!todo.length) {
      toast('No more overlapping parts here.');
      return;
    }
    const outline = outlineFor(ctx, primary);
    const actions = [];
    const wayIds = [];
    todo.forEach((part) => {
      const tags = partTags(part, cluster);
      if (part.key === primary.key && outline) {
        const way = new iD.osmWay({ nodes: outline.nodes.slice(), tags });
        actions.push(iD.actionAddEntity(way));
        wayIds.push(way.id);
        return;
      }
      const built = newBuildingActions(ctx, part, tags);
      if (!built) return;
      actions.push(...built.actions);
      wayIds.push(built.wayId);
    });
    if (!wayIds.length) {
      toast('Parts have too few points.');
      return;
    }
    const top = Math.max(...cluster.map(heightOf));
    if (CONFIG.outlineHeight === 'max' && outline && top > 0) {
      actions.push(raiseOutlineHeight(outline.id, top));
    }
    ctx.perform(...actions, 'Add building parts from Rio buildings service');
    ctx.select(wayIds);
    toast(
      'Added ' + wayIds.length + ' part(s): ' +
        todo.map((part) => describe(part) + (partTags(part, cluster).min_height ? ' from ' + partTags(part, cluster).min_height + ' m' : '')).join('; '),
    );
  }

  /**
   * @returns {boolean} true when the outline was changed or created
   */
  function updateOrCreate(ctx, loc, primary, candidates, forceNew, partsAreAdded) {
    const iD = (ctx && ctx.lib) || window.iD;
    const existing = forceNew
      ? null
      : findExistingBuilding(ctx, representativePoints(primary, loc));
    const parts = pendingParts(ctx, primary, candidates);
    const skipHeight = CONFIG.outlineHeight !== 'max' && parts.length > 0;
    const hint =
      parts.length && !partsAreAdded
        ? ` ${parts.length} overlapping part(s) not added: Alt+click adds them.`
        : '';

    if (existing) {
      const ratio = primary.area / ringArea(existing.ring);
      const [minRatio, maxRatio] = CONFIG.replaceAreaRatio;
      if (ratio < minRatio || ratio > maxRatio) {
        toast(
          'Existing building here differs a lot in size from the footprint. Nothing changed. ' +
            'Use Alt+Ctrl+click to create a new one.',
        );
        return false;
      }
      const action = replaceGeometryAction(ctx, existing.way, primary, skipHeight);
      if (!action) {
        toast('Footprint has too few points.');
        return false;
      }
      ctx.perform(action, 'Update building outline from Rio buildings service');
      ctx.select([existing.way.id]);
      toast(`Updated the existing building outline.${hint}`);
      return true;
    }

    const outlineTags = buildTags(primary.props, false);
    if (skipHeight) delete outlineTags.height;
    const built = newBuildingActions(ctx, primary, outlineTags);
    if (!built) {
      toast('Footprint has too few points.');
      return false;
    }
    ctx.perform(...built.actions, 'Add building from Rio buildings service');
    ctx.select([built.wayId]);
    toast(`Building added (${describe(primary)}).${hint}`);
    return true;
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
      if (CONFIG.skipBases && isBase(primary, candidates)) {
        toast('This footprint is a yard or lot holding taller buildings. Click one of the buildings on it.');
        return;
      }
      const withParts = !event[CONFIG.outlineOnlyKey];
      const hasParts = withParts && pendingParts(ctx, primary, candidates).length > 0;
      ctx.batch(() => {
        const done = updateOrCreate(
          ctx,
          loc,
          primary,
          candidates,
          Boolean(event[CONFIG.forceNewKey]),
          hasParts,
        );
        if (done && hasParts) addParts(ctx, primary, candidates);
      });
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
    const existing = findExistingBuilding(ctx, representativePoints(primary, loc));
    const parts = pendingParts(ctx, primary, candidates).length;
    const base = existing ? 'Click: update outline' : 'Click: add building';
    return parts ? `${base} + ${parts} part(s)` : base;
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
      { part: target.primary, color: target.skip ? '#8e8e93' : '#0a84ff', width: 3, fill: 0.28 },
    ];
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
    hover.label.textContent = target.text;
    hover.label.style.display = 'block';
    hover.label.style.left = `${hover.x + 16}px`;
    hover.label.style.top = `${hover.y + 18}px`;
    document.documentElement.classList.add('building-picker-armed');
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
      const skip = CONFIG.skipBases && isBase(primary, candidates);
      const parts = skip ? [] : overlappingParts(primary, candidates);
      const target = { loc, primary, candidates, parts, skip };
      target.text = skip
        ? `${describe(primary)}\nYard or lot: click a building on it`
        : `${describe(primary)}\n${previewAction(ctx, target)}`;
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
    const mapNode = mapNodeOf(ctx);
    hover.inMap = Boolean(
      mapNode && event.target instanceof Node && mapNode.contains(event.target),
    );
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

  function start() {
    document.addEventListener('pointermove', updateHover, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', hidePreview);
    document.addEventListener('pointerdown', onPointerPhase, true);
    document.addEventListener('pointerup', onPointerPhase, true);
    document.addEventListener('mousedown', onPointerPhase, true);
    document.addEventListener('mouseup', onPointerPhase, true);
    document.addEventListener('click', onClick, true);
    toast('Building picker ready. Hold Alt to preview, click to add. Alt+Shift: outline only. Alt+Ctrl: force new.');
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
      newBuildingActions,
      replaceGeometryAction,
      findExistingBuilding,
      representativePoints,
      pendingParts,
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
