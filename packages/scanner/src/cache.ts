/**
 * Where registry and advisory lookups keep answers between scans. The default lives in memory for the life of the
 * process (a warm serverless instance, one CLI run); pass another, e.g. backed by Redis, to share it.
 */
export interface LookupCache {
  get(key: string): unknown | Promise<unknown>;
  set(key: string, value: unknown, ttlMs: number): void | Promise<void>;
}

/** An in-memory cache that forgets entries after their TTL and keeps at most `max` of them. */
export function memoryCache(max = 5000): LookupCache {
  const entries = new Map<string, { value: unknown; until: number }>();
  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (hit.until < Date.now()) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value, ttlMs) {
      entries.delete(key);
      entries.set(key, { value, until: Date.now() + ttlMs });
      // Maps keep insertion order, so the first key is the oldest.
      while (entries.size > max) entries.delete(entries.keys().next().value!);
    },
  };
}

/** Shared by lookups that use the real network. Lookups given their own `fetch` (tests) get no default cache. */
export const defaultCache = memoryCache();

/** Reads `key` from `cache`, or computes, stores and returns it. Undefined results aren't stored. */
export async function cached<T>(cache: LookupCache | undefined, key: string, ttlMs: number, load: () => Promise<T | undefined>): Promise<T | undefined> {
  if (cache) {
    const hit = await cache.get(key);
    if (hit !== undefined) return hit as T;
  }
  const value = await load();
  if (cache && value !== undefined) await cache.set(key, value, ttlMs);
  return value;
}
