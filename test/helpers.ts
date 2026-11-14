// @ts-nocheck
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { api } from './api';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The iD namespace that test/setup.ts loaded into the window. */
export const iD = (window as any).iD;

/** One assertion that carries the label of the scenario, so a failure names what broke. */
export const check = (label, cond) => {
  expect(Boolean(cond), label).toBe(true);
};

/** The polygon features of a captured ArcGIS response, either a feature list or a GeoJSON collection. */
export function readFeatures(name) {
  const data = JSON.parse(readFileSync(path.join(here, 'real', name), 'utf8'));
  const list = Array.isArray(data) ? data : data.features;
  return list.filter((f) => f.geometry && /Polygon/.test(f.geometry.type));
}

export function readJson(name) {
  return JSON.parse(readFileSync(path.join(here, 'real', name), 'utf8'));
}

/** Footprints in the shape the script works with. */
export function toCandidates(features) {
  return features.map((f) => {
    const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0];
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    return {
      key: String(f.id),
      props: f.properties,
      ring,
      bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      area: api.ringArea(ring),
      code: String(f.properties.Tipo || '').split(' ')[0],
      distance: 0,
    };
  });
}

/** The footprints within r meters of a point, nearest first. */
export function around(all, loc, r) {
  return all
    .map((c) => ({ ...c, distance: api.ringContains(c.ring, loc) ? 0 : api.distanceToRing(c.ring, loc) }))
    .filter((c) => c.distance <= r)
    .sort((a, b) => a.distance - b.distance);
}

/** An editor context over a real iD graph, with the parts of the wrapper the script uses. */
export function mkctx() {
  let graph = new iD.coreGraph();
  return {
    lib: iD,
    graph: () => graph,
    get g() {
      return graph;
    },
    history: () => ({ intersects: () => Object.values(graph.entities).filter(Boolean) }),
    perform: (...a) => {
      a.filter((x) => typeof x === 'function').forEach((f) => (graph = f(graph)));
    },
    select() {},
    batch: (f) => f(),
    projection: { invert: (p) => p },
    project: (p) => p,
    mapNode: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) }),
  };
}
