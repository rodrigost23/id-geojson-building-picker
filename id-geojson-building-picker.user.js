// ==UserScript==
// @name         iD building picker (Rio edificacoes)
// @namespace    id-geojson-building-picker
// @version      0.6.1
// @updateURL    https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @downloadURL  https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @description  Alt+click a building in iD to fetch its footprint from the Rio de Janeiro buildings service. Updates the existing OSM building when there is one, otherwise creates it. Alt+Shift+click adds overlapping parts as building:part. Alt+Ctrl+click always creates a new building.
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
    modifierKey: 'altKey',
    partsKey: 'shiftKey',
    forceNewKey: 'ctrlKey',
    serviceUrl:
      'https://services5.arcgis.com/mgrvZxGU0bSJbVld/arcgis/rest/services/Quadras_Lotes_Edificacoes/FeatureServer/0/query',
    heightProperty: 'ALTURA',
    typeProperty: 'Tipo',
    addHeight: true,
    minHeight: 2,
    baseTags: { building: 'yes' },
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
    typePriority: ['A101', 'A121', 'A113', 'A119', 'A120', 'A122', 'A103', 'A104', 'A105'],
    // Skip a low, large footprint as main building when it holds at least
    // minBodies separate footprints that are minGain meters taller and
    // minAreaRatio times smaller.
    baseDetection: [10, 2, 2],
    // How the building outline height is handled when building parts exist.
    // leave: the outline gets no height from this script and parts carry the heights.
    // max: the outline is raised to the tallest part, as the OSM wiki recommends.
    outlineHeight: 'leave',
    searchRadiusPx: 12,
    maxRadiusMeters: 15,
    reuseNodeMeters: 0.5,
    replaceAreaRatio: [0.2, 5],
    precision: 7,
    contextTimeoutMs: 30000,
  };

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
    return {
      raw,
      lib: window.iD,
      graph: () => raw.graph(),
      history: () => raw.history(),
      perform: (...args) => raw.perform(...args),
      select: (ids) => raw.enter(window.iD.modeSelect(raw, ids)),
      projection: raw.projection,
      mapNode: () => raw.container().select('.main-map').node(),
    };
  }

  function wrapRapidContext(raw, rapid) {
    const editor = raw.systems.editor;
    const Extent = raw.viewport.visibleExtent().constructor;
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
        editor.commit({ annotation, selectedIDs: [] });
      },
      select: (ids) => raw.enter('select-osm', { selection: { osm: ids } }),
      projection: { invert: (point) => raw.viewport.unproject(point) },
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

  const METERS_PER_DEGREE = 111320;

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

  function outerRing(geometry) {
    if (geometry.type === 'Polygon') return geometry.coordinates[0];
    if (geometry.type === 'MultiPolygon') return geometry.coordinates[0][0];
    return [];
  }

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

  function buildTags(props, asPart) {
    const base = asPart
      ? { 'building:part': 'yes' }
      : CONFIG.typeTags[typeCode(props)] || CONFIG.baseTags;
    const tags = { ...base };
    const height = heightValue(props);
    if (height) tags.height = height;
    return tags;
  }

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
        const contains = ringContains(ring, loc);
        return {
          key: String(feature.id ?? JSON.stringify(ring[0])),
          props,
          ring,
          bounds: ringBounds(ring),
          area: ringArea(ring),
          code: typeCode(props),
          distance: contains ? 0 : distanceToRing(ring, loc),
        };
      });

    candidates.sort(
      (a, b) =>
        a.distance - b.distance || priorityOf(a.code) - priorityOf(b.code) || b.area - a.area,
    );
    return candidates;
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
        (interiorShare(c, primary) >= 0.5 || interiorShare(primary, c) >= 0.5),
    );
  }

  function openRing(ring) {
    const rounded = ring.map(([lon, lat]) => [
      Number(lon.toFixed(CONFIG.precision)),
      Number(lat.toFixed(CONFIG.precision)),
    ]);
    const first = rounded[0];
    const last = rounded[rounded.length - 1];
    return first[0] === last[0] && first[1] === last[1] ? rounded.slice(0, -1) : rounded;
  }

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

  function updateOrCreate(ctx, loc, primary, candidates, forceNew) {
    const iD = (ctx && ctx.lib) || window.iD;
    const existing = forceNew
      ? null
      : findExistingBuilding(ctx, representativePoints(primary, loc));
    const parts = pendingParts(ctx, primary, candidates);
    const skipHeight = CONFIG.outlineHeight !== 'max' && parts.length > 0;
    const hint = parts.length
      ? ` ${parts.length} overlapping part(s): Alt+Shift+click to add.`
      : '';

    if (existing) {
      const ratio = primary.area / ringArea(existing.ring);
      const [minRatio, maxRatio] = CONFIG.replaceAreaRatio;
      if (ratio < minRatio || ratio > maxRatio) {
        toast(
          'Existing building here differs a lot in size from the footprint. Nothing changed. ' +
            'Use Alt+Ctrl+click to create a new one.',
        );
        return;
      }
      const action = replaceGeometryAction(ctx, existing.way, primary, skipHeight);
      if (!action) {
        toast('Footprint has too few points.');
        return;
      }
      ctx.perform(action, 'Update building outline from Rio buildings service');
      ctx.select([existing.way.id]);
      toast(`Updated the existing building outline.${hint}`);
      return;
    }

    const outlineTags = buildTags(primary.props, false);
    if (skipHeight) delete outlineTags.height;
    const built = newBuildingActions(ctx, primary, outlineTags);
    if (!built) {
      toast('Footprint has too few points.');
      return;
    }
    ctx.perform(...built.actions, 'Add building from Rio buildings service');
    ctx.select([built.wayId]);
    toast(`Building added (${describe(primary)}).${hint}`);
  }

  async function onClick(event) {
    const ctx = getContext();
    if (!ctx || !shouldHandle(ctx, event)) return;
    swallow(event);
    if (busy) return;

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
      if (event[CONFIG.partsKey]) {
        addParts(ctx, primary, candidates);
      } else {
        updateOrCreate(ctx, loc, primary, candidates, Boolean(event[CONFIG.forceNewKey]));
      }
    } catch (err) {
      console.error('[building-picker]', err);
      toast(`Request failed: ${err.message}`);
    } finally {
      busy = false;
    }
  }

  function start() {
    document.addEventListener('pointerdown', onPointerPhase, true);
    document.addEventListener('pointerup', onPointerPhase, true);
    document.addEventListener('mousedown', onPointerPhase, true);
    document.addEventListener('mouseup', onPointerPhase, true);
    document.addEventListener('click', onClick, true);
    toast('Building picker ready. Alt+click: building. Alt+Shift: parts. Alt+Ctrl: force new.');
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
