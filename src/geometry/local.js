import { CONFIG } from '../config.js';

// Geometry helpers. Coordinates are [lon, lat]; local math uses meters.

export const METERS_PER_DEGREE = 111320;

/**
 * @param {number[]} origin
 * @param {number[]} point
 * @returns {number[]}
 */
export function toLocal(origin, point) {
  const scale = Math.cos((origin[1] * Math.PI) / 180) * METERS_PER_DEGREE;
  return [(point[0] - origin[0]) * scale, (point[1] - origin[1]) * METERS_PER_DEGREE];
}

export function distanceMeters(a, b) {
  const [x, y] = toLocal(a, b);
  return Math.hypot(x, y);
}

export function ringContains(ring, point) {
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

export function ringArea(ring) {
  const local = ring.map((p) => toLocal(ring[0], p));
  let sum = 0;
  for (let i = 0, j = local.length - 1; i < local.length; j = i++) {
    sum += local[j][0] * local[i][1] - local[i][0] * local[j][1];
  }
  return Math.abs(sum) / 2;
}

export function segmentDistance(p, a, b) {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  let t = len2 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby));
}

export function distanceToRing(ring, point) {
  const local = ring.map((p) => toLocal(point, p));
  let best = Infinity;
  for (let i = 0; i < local.length - 1; i++) {
    best = Math.min(best, segmentDistance([0, 0], local[i], local[i + 1]));
  }
  return best;
}

export function ringBounds(ring) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function boundsOverlap(a, b) {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

/**
 * @param {any} geometry
 * @returns {number[][]}
 */
export function outerRing(geometry) {
  if (geometry.type === 'Polygon') return geometry.coordinates[0];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates[0][0];
  return [];
}

// Editing helpers.

/**
 * @param {number[][]} ring
 * @returns {number[][]}
 */
export function openRing(ring) {
  const rounded = ring.map(([lon, lat]) => [
    Number(lon.toFixed(CONFIG.precision)),
    Number(lat.toFixed(CONFIG.precision)),
  ]);
  const first = rounded[0];
  const last = rounded[rounded.length - 1];
  return first[0] === last[0] && first[1] === last[1] ? rounded.slice(0, -1) : rounded;
}

export function segmentMeters(point, a, b) {
  return segmentDistance([0, 0], toLocal(point, a), toLocal(point, b));
}

export function round1(value) {
  return Math.round(value * 10) / 10;
}

export function closedRing(ring) {
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
}
