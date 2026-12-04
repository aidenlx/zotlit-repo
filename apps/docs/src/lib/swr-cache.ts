import { waitUntil } from "cloudflare:workers";
import { DateTime } from "effect";

import { baseURL } from "./shared.ts";

export interface Freshness {
  freshMs: number;
  staleMs: number;
  timeoutMs: number;
}

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

type CacheState = "fresh" | "stale" | "expired";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export function cacheState(
  entry: Pick<CacheEntry<unknown>, "fetchedAt"> | undefined,
  now: number,
  freshness: Freshness,
): CacheState {
  if (!entry) return "expired";
  const age = now - entry.fetchedAt;
  if (age < freshness.freshMs) return "fresh";
  return age < freshness.staleMs ? "stale" : "expired";
}

const RETAIN_SECONDS = 7 * 24 * 60 * 60;

function cacheUrl(key: string) {
  return new URL(`/_swr-cache/${encodeURIComponent(key)}`, baseURL).href;
}

function hasDefaultCache(
  storage: CacheStorage,
): storage is CacheStorage & { default: Cache } {
  return "default" in storage;
}

function store(): Cache | undefined {
  if (typeof caches === "undefined" || !hasDefaultCache(caches))
    return undefined;
  return caches.default;
}

async function readEntry<T>(key: string): Promise<CacheEntry<T> | undefined> {
  const hit = await store()?.match(cacheUrl(key));
  return hit ? await hit.json<CacheEntry<T>>() : undefined;
}

async function refresh<T>(
  key: string,
  freshness: Freshness,
  fetcher: (fetch: Fetch) => Promise<T | null>,
): Promise<T | null> {
  try {
    const value = await fetcher((input, init) =>
      fetch(input, {
        ...init,
        signal: AbortSignal.timeout(freshness.timeoutMs),
      }),
    );
    if (value === null) return null;
    const entry: CacheEntry<T> = {
      value,
      fetchedAt: DateTime.toEpochMillis(DateTime.nowUnsafe()),
    };
    await store()?.put(
      cacheUrl(key),
      Response.json(entry, {
        headers: {
          "cache-control": `max-age=${RETAIN_SECONDS}`,
        },
      }),
    );
    return value;
  } catch {
    return null;
  }
}

export async function cached<T>(
  key: string,
  freshness: Freshness,
  fetcher: (fetch: Fetch) => Promise<T | null>,
): Promise<T | null> {
  const entry = await readEntry<T>(key);
  const state = cacheState(
    entry,
    DateTime.toEpochMillis(DateTime.nowUnsafe()),
    freshness,
  );
  if (entry && state === "fresh") return entry.value;
  if (entry && state === "stale") {
    waitUntil(refresh(key, freshness, fetcher));
    return entry.value;
  }
  return (await refresh(key, freshness, fetcher)) ?? entry?.value ?? null;
}
