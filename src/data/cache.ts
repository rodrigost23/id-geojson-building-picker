import { CONFIG } from '../config.js';
import { distanceMeters } from '../geometry/local.js';
import type { Candidate, Point } from '../types.js';

// What the city service answered, kept so it is not asked twice. The footprints are from a fixed survey and never
// change, so nothing expires. Everything lives in memory and, when the browser allows it, in IndexedDB too, so it
// survives a reload. Without IndexedDB (a private window, a blocked page) it is memory only.

/** Bump this when the way an address record is built from the cadastre rows changes, so old records are dropped. */
const CACHE_VERSION = 1;
const DATABASE = `building-picker-cache-${CACHE_VERSION}`;
const STORES = ['circles', 'features', 'addresses', 'streets'] as const;
type StoreName = (typeof STORES)[number];

/** A search that was made: its centre, radius and the footprints it found. */
export interface Circle {
  x: number;
  y: number;
  radius: number;
  keys: string[];
  at: number;
}

export type StoredFootprint = Omit<Candidate, 'distance'>;

export const footprintStore = {
  circles: [] as Circle[],
  features: new Map<string, StoredFootprint>(),
};

/** Address records by cadastre code and street data by street code. A null value means the cadastre has nothing. */
export const addressCache = new Map<string, any>();
export const streetCache = new Map<number, any>();

let database: Promise<IDBDatabase | null> | null = null;
let ready: Promise<void> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (!database) {
    database = new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') return resolve(null);
        const request = indexedDB.open(DATABASE, 1);
        request.onupgradeneeded = () => STORES.forEach((name) => request.result.createObjectStore(name));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch (err) {
        resolve(null);
      }
    });
  }
  return database;
}

async function readAll(name: StoreName): Promise<[IDBValidKey, any][]> {
  const db = await openDatabase();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const store = db.transaction(name, 'readonly').objectStore(name);
      const keys = store.getAllKeys();
      const values = store.getAll();
      values.onsuccess = () => resolve((keys.result || []).map((key, i) => [key, values.result[i]]));
      values.onerror = () => resolve([]);
    } catch (err) {
      resolve([]);
    }
  });
}

/** Writes and removals are fire and forget: a failure only means the next session asks the service again. */
export async function persist(name: StoreName, put: [IDBValidKey, unknown][], remove: IDBValidKey[] = []) {
  const db = await openDatabase();
  if (!db || (!put.length && !remove.length)) return;
  try {
    const store = db.transaction(name, 'readwrite').objectStore(name);
    put.forEach(([key, value]) => store.put(value, key));
    remove.forEach((key) => store.delete(key));
  } catch (err) {
    console.warn('[building-picker] could not save to the cache', err);
  }
}

/** Reads what an earlier session saved, once. Always settles, with or without a database. */
export function cacheReady(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const [circles, features, addresses, streets] = await Promise.all(STORES.map(readAll));
      const known = new Map(features as [string, StoredFootprint][]);
      const kept = (circles.map(([, value]) => value as Circle).sort((a, b) => a.at - b.at)).slice(-CONFIG.cacheMaxSearches);
      footprintStore.circles.push(...kept);
      kept.forEach((circle) => circle.keys.forEach((key) => known.has(key) && footprintStore.features.set(key, known.get(key) as StoredFootprint)));
      (addresses as [string, unknown][]).forEach(([key, value]) => addressCache.set(key, value));
      (streets as [number, unknown][]).forEach(([key, value]) => streetCache.set(Number(key), value));
      const dropped = circles.length - kept.length;
      if (dropped > 0) {
        const keep = new Set(kept.flatMap((circle) => circle.keys));
        persist('circles', [], circles.slice(0, dropped).map(([key]) => key));
        persist('features', [], [...known.keys()].filter((key) => !keep.has(key)));
      }
    })().catch((err) => {
      console.warn('[building-picker] could not read the cache', err);
    });
  }
  return ready;
}

/** The footprints within a radius of a point when an earlier search already covered the whole circle. */
export function cachedFootprints(loc: Point, radius: number): StoredFootprint[] | null {
  const hit = footprintStore.circles.find((circle) => distanceMeters([circle.x, circle.y], loc) + radius <= circle.radius);
  if (!hit) return null;
  return hit.keys.map((key) => footprintStore.features.get(key)).filter((item): item is StoredFootprint => !!item);
}

/** Remembers a search and its footprints. */
export function rememberSearch(loc: Point, radius: number, found: StoredFootprint[]) {
  const circle: Circle = { x: loc[0], y: loc[1], radius, keys: found.map((item) => item.key), at: Date.now() };
  footprintStore.circles.push(circle);
  found.forEach((item) => footprintStore.features.set(item.key, item));
  persist('circles', [[`${circle.x},${circle.y},${circle.radius}`, circle]]);
  persist('features', found.map((item) => [item.key, item]));
}

/** Empties the memory and the saved copy, for the tests and for starting over. */
export async function clearCache() {
  footprintStore.circles.length = 0;
  footprintStore.features.clear();
  addressCache.clear();
  streetCache.clear();
  const db = await openDatabase();
  if (!db) return;
  try {
    const transaction = db.transaction([...STORES], 'readwrite');
    STORES.forEach((name) => transaction.objectStore(name).clear());
  } catch (err) {
    // Nothing saved, nothing to clear.
  }
}
