// ==UserScript==
// @name         iD GeoJSON building picker
// @namespace    id-geojson-building-picker
// @version      0.1.0
// @description  Alt+click a polygon from the custom GeoJSON data layer in iD to create an editable OSM building from it, one at a time.
// @match        https://www.openstreetmap.org/edit*
// @match        https://ideditor.com/*
// @match        https://rapideditor.org/*
// @match        https://*.ideditor.org/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  /**
   * @typedef {[number, number]} Position
   * @typedef {Position[][]} PolygonRings
   * @typedef {{ key: string, rings: PolygonRings, props: Record<string, unknown> }} SourcePolygon
   */

  const CONFIG = {
    /** Modifier that must be held while clicking: altKey, ctrlKey, shiftKey or metaKey. */
    modifierKey: 'altKey',
    /** Property of the GeoJSON features that holds the building height in meters. */
    heightProperty: 'ALTURA',
    /** Add a height tag when the property holds a usable value. */
    addHeight: true,
    /** Heights at or below this value are ignored. */
    minHeight: 2,
    /** Tags applied to every created building. */
    baseTags: { building: 'yes' },
    /** Coordinate decimals kept for created nodes. */
    precision: 7,
  };

  const addedKeys = new Set();
  let cachedSource = null;
  let cachedPolygons = [];

  function getContext() {
    const candidate = window.context || window.id || null;
    const ready =
      candidate &&
      typeof candidate.perform === 'function' &&
      typeof candidate.layers === 'function' &&
      candidate.projection &&
      typeof window.iD === 'object';
    return ready ? candidate : null;
  }

  function notify(ctx, message) {
    try {
      ctx.ui().flash.duration(3000).label(message)();
    } catch (err) {
      console.info('[geojson-building-picker]', message);
    }
  }

  /**
   * @param {unknown} geometry
   * @returns {PolygonRings[]}
   */
  function polygonsFromGeometry(geometry) {
    if (!geometry || typeof geometry !== 'object') return [];
    if (geometry.type === 'Polygon') return [geometry.coordinates];
    if (geometry.type === 'MultiPolygon') return geometry.coordinates;
    return [];
  }

  /**
   * @param {any} geojson
   * @returns {SourcePolygon[]}
   */
  function buildPolygonIndex(geojson) {
    let features = [];
    if (geojson && geojson.type === 'FeatureCollection') features = geojson.features || [];
    else if (geojson && geojson.type === 'Feature') features = [geojson];
    else if (geojson && geojson.type) features = [{ type: 'Feature', geometry: geojson, properties: {} }];

    const result = [];
    features.forEach((feature, featureIndex) => {
      polygonsFromGeometry(feature.geometry).forEach((rings, polygonIndex) => {
        if (!rings || !rings.length) return;
        result.push({
          key: `${featureIndex}:${polygonIndex}`,
          rings,
          props: feature.properties || {},
        });
      });
    });
    return result;
  }

  function getPolygons(ctx) {
    const layer = ctx.layers().layer('data');
    const source = layer && typeof layer.geojson === 'function' ? layer.geojson() : null;
    if (!source) return [];
    if (source !== cachedSource) {
      cachedSource = source;
      cachedPolygons = buildPolygonIndex(source);
      addedKeys.clear();
    }
    return cachedPolygons;
  }

  /**
   * @param {Position[]} ring
   * @param {Position} point
   */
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

  /**
   * @param {PolygonRings} rings
   * @param {Position} point
   */
  function polygonContains(rings, point) {
    if (!ringContains(rings[0], point)) return false;
    for (let i = 1; i < rings.length; i++) {
      if (ringContains(rings[i], point)) return false;
    }
    return true;
  }

  /**
   * @param {Record<string, unknown>} props
   * @returns {Record<string, string>}
   */
  function buildTags(props) {
    const tags = { ...CONFIG.baseTags };
    if (CONFIG.addHeight) {
      const raw = Number(props[CONFIG.heightProperty]);
      if (Number.isFinite(raw) && raw > CONFIG.minHeight) {
        tags.height = String(Math.round(raw * 10) / 10);
      }
    }
    return tags;
  }

  /**
   * @param {any} ctx
   * @param {SourcePolygon} polygon
   */
  function addBuilding(ctx, polygon) {
    const iD = window.iD;
    const outer = polygon.rings[0].map(([lon, lat]) => [
      Number(lon.toFixed(CONFIG.precision)),
      Number(lat.toFixed(CONFIG.precision)),
    ]);
    const first = outer[0];
    const last = outer[outer.length - 1];
    const open = first[0] === last[0] && first[1] === last[1] ? outer.slice(0, -1) : outer;
    if (open.length < 3) return null;

    const nodes = open.map((loc) => iD.osmNode({ loc }));
    const nodeIds = nodes.map((node) => node.id);
    const way = iD.osmWay({ nodes: nodeIds.concat(nodeIds[0]), tags: buildTags(polygon.props) });

    ctx.perform(
      ...nodes.map((node) => iD.actionAddEntity(node)),
      iD.actionAddEntity(way),
      'Add building from GeoJSON layer',
    );
    ctx.enter(iD.modeSelect(ctx, [way.id]));
    return way;
  }

  function insideMap(ctx, target) {
    const mapNode = ctx.container().select('.main-map').node();
    return Boolean(mapNode && target instanceof Node && mapNode.contains(target));
  }

  function shouldHandle(ctx, event) {
    return Boolean(event[CONFIG.modifierKey]) && event.button === 0 && insideMap(ctx, event.target);
  }

  function swallow(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function onPointerPhase(event) {
    const ctx = getContext();
    if (ctx && shouldHandle(ctx, event)) swallow(event);
  }

  function onClick(event) {
    const ctx = getContext();
    if (!ctx || !shouldHandle(ctx, event)) return;
    swallow(event);

    const polygons = getPolygons(ctx);
    if (!polygons.length) {
      notify(ctx, 'No custom GeoJSON layer is loaded.');
      return;
    }

    const mapNode = ctx.container().select('.main-map').node();
    const rect = mapNode.getBoundingClientRect();
    const loc = ctx.projection.invert([event.clientX - rect.left, event.clientY - rect.top]);

    const hit = polygons.find((polygon) => polygonContains(polygon.rings, loc));
    if (!hit) {
      notify(ctx, 'No GeoJSON polygon under the cursor.');
      return;
    }
    if (addedKeys.has(hit.key)) {
      notify(ctx, 'This polygon was already added.');
      return;
    }

    const way = addBuilding(ctx, hit);
    if (!way) {
      notify(ctx, 'Polygon has too few points.');
      return;
    }
    addedKeys.add(hit.key);
    if (hit.rings.length > 1) {
      notify(ctx, 'Building added. Inner rings (holes) were skipped.');
    }
  }

  function start() {
    document.addEventListener('pointerdown', onPointerPhase, true);
    document.addEventListener('pointerup', onPointerPhase, true);
    document.addEventListener('mousedown', onPointerPhase, true);
    document.addEventListener('mouseup', onPointerPhase, true);
    document.addEventListener('click', onClick, true);
    console.info('[geojson-building-picker] ready');
  }

  const timer = setInterval(() => {
    if (getContext()) {
      clearInterval(timer);
      start();
    }
  }, 500);
})();
