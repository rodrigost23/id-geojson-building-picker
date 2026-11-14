import { CONFIG } from '../config.js';
import type { Bounds, Point, Ring } from '../types.js';

// Geometry helpers. Coordinates are [lon, lat]; local math uses meters.

export const METERS_PER_DEGREE = 111320;

export function toLocal(origin: Point, point: Point) {
  const scale = Math.cos((origin[1] * Math.PI) / 180) * METERS_PER_DEGREE;
  return [(point[0] - origin[0]) * scale, (point[1] - origin[1]) * METERS_PER_DEGREE];
}

export function distanceMeters(a: Point, b: Point) {
  const [x, y] = toLocal(a, b);
  return Math.hypot(x, y);
}

export function ringContains(ring: Ring, point: Point) {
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

export function ringArea(ring: Ring) {
  const local = ring.map((p) => toLocal(ring[0], p));
  let sum = 0;
  for (let i = 0, j = local.length - 1; i < local.length; j = i++) {
    sum += local[j][0] * local[i][1] - local[i][0] * local[j][1];
  }
  return Math.abs(sum) / 2;
}

export function segmentDistance(p: Point, a: Point, b: Point) {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  let t = len2 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby));
}

export function distanceToRing(ring: Ring, point: Point) {
  const local = ring.map((p) => toLocal(point, p));
  let best = Infinity;
  for (let i = 0; i < local.length - 1; i++) {
    best = Math.min(best, segmentDistance([0, 0], local[i], local[i + 1]));
  }
  return best;
}

export function ringBounds(ring: Ring) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function boundsOverlap(a: Bounds, b: Bounds) {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

export function outerRing(geometry: { type: string; coordinates: any }): Ring {
  if (geometry.type === 'Polygon') return geometry.coordinates[0];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates[0][0];
  return [];
}

// Editing helpers.

export function openRing(ring: Ring) {
  const rounded = ring.map(([lon, lat]) => [
    Number(lon.toFixed(CONFIG.precision)),
    Number(lat.toFixed(CONFIG.precision)),
  ]);
  const first = rounded[0];
  const last = rounded[rounded.length - 1];
  return first[0] === last[0] && first[1] === last[1] ? rounded.slice(0, -1) : rounded;
}

export function segmentMeters(point: Point, a: Point, b: Point) {
  return segmentDistance([0, 0], toLocal(point, a), toLocal(point, b));
}

export function round1(value: number) {
  return Math.round(value * 10) / 10;
}

export function closedRing(ring: Ring) {
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
}
