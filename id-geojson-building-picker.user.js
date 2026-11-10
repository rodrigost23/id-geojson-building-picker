// ==UserScript==
// @name         iD building picker (Rio edificacoes)
// @namespace    id-geojson-building-picker
// @version      0.3.1
// @updateURL    https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @downloadURL  https://gist.githubusercontent.com/rodrigost23/fd2685f5111f64d69dcfc4d0dfa3de62/raw/id-geojson-building-picker.user.js
// @description  Alt+click a building in iD to fetch its footprint from the Rio de Janeiro buildings service and create an editable OSM building from it.
// @match        https://www.openstreetmap.org/id*
// @match        https://ideditor.netlify.app/*
// @match        https://ideditor-release.netlify.app/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    /** Modifier that must be held while clicking: altKey, ctrlKey, shiftKey or metaKey. */
    modifierKey: 'altKey',
    /** Feature service layer queried on click. */
    serviceUrl:
      'https://services5.arcgis.com/mgrvZxGU0bSJbVld/arcgis/rest/services/Quadras_Lotes_Edificacoes/FeatureServer/0/query',
    /** Property that holds the building height in meters. */
    heightProperty: 'ALTURA',
    /** Add a height tag when the property holds a usable value. */
    addHeight: true,
    /** Heights at or below this value are ignored. */
    minHeight: 2,
    /** Tags applied to every created building. */
    baseTags: { building: 'yes' },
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

  const addedKeys = new Set();
  let busy = false;

  function getContext() {
    const candidate = window.__buildingPickerContext || window.context || window.id || null;
    const ready =
      candidate &&
      typeof candidate.perform === 'function' &&
      typeof candidate.enter === 'function' &&
      candidate.projection &&
      typeof window.iD === 'object';
    return ready ? candidate : null;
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
        'pointer-events:none;opacity:0;transition:opacity 0.2s;';
      document.body.appendChild(box);
    }
    box.textContent = message;
    box.style.opacity = '1';
    clearTimeout(box._hideTimer);
    box._hideTimer = setTimeout(() => {
      box.style.opacity = '0';
    }, 3000);
  }

  /**
   * @param {number} lon
   * @param {number} lat
   * @returns {Promise<any|null>}
   */
  async function fetchFootprint(lon, lat) {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: JSON.stringify({ x: lon, y: lat, spatialReference: { wkid: 4326 } }),
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: `FID,${CONFIG.heightProperty}`,
      outSR: '4326',
      returnGeometry: 'true',
      f: 'geojson',
    });
    const response = await fetch(`${CONFIG.serviceUrl}?${params.toString()}`);
    if (!response.ok) throw new Error(`Service answered ${response.status}`);
    const data = await response.json();
    const features = Array.isArray(data.features) ? data.features : [];
    return features.find((f) => f.geometry && /Polygon/.test(f.geometry.type)) || null;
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
   * @param {any} feature
   */
  function addBuilding(ctx, feature) {
    const iD = window.iD;
    const ring = outerRing(feature.geometry).map(([lon, lat]) => [
      Number(lon.toFixed(CONFIG.precision)),
      Number(lat.toFixed(CONFIG.precision)),
    ]);
    if (ring.length < 4) return null;
    const first = ring[0];
    const last = ring[ring.length - 1];
    const open = first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring;
    if (open.length < 3) return null;

    const nodes = open.map((loc) => new iD.osmNode({ loc }));
    const nodeIds = nodes.map((node) => node.id);
    const way = new iD.osmWay({
      nodes: nodeIds.concat(nodeIds[0]),
      tags: buildTags(feature.properties || {}),
    });

    ctx.perform(
      ...nodes.map((node) => iD.actionAddEntity(node)),
      iD.actionAddEntity(way),
      'Add building from Rio buildings service',
    );
    ctx.enter(iD.modeSelect(ctx, [way.id]));
    return way;
  }

  function mapNodeOf(ctx) {
    return ctx.container().select('.main-map').node();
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

  async function onClick(event) {
    const ctx = getContext();
    if (!ctx || !shouldHandle(ctx, event)) return;
    swallow(event);
    if (busy) return;

    const rect = mapNodeOf(ctx).getBoundingClientRect();
    const loc = ctx.projection.invert([event.clientX - rect.left, event.clientY - rect.top]);
    busy = true;
    try {
      const feature = await fetchFootprint(loc[0], loc[1]);
      if (!feature) {
        toast('No building footprint at this point.');
        return;
      }
      const key = String(feature.id ?? JSON.stringify(feature.geometry.coordinates[0][0]));
      if (addedKeys.has(key)) {
        toast('This building was already added.');
        return;
      }
      const way = addBuilding(ctx, feature);
      if (!way) {
        toast('Footprint has too few points.');
        return;
      }
      addedKeys.add(key);
      toast('Building added.');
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
    toast('Building picker ready. Alt+click a building.');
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

