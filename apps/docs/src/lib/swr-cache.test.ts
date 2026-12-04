import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Freshness } from "./swr-cache.ts";
import { cacheState, cached } from "./swr-cache.ts";

const waitUntil = vi.hoisted(() =>
  vi.fn<(promise: Promise<unknown>) => void>(),
);
vi.mock("cloudflare:workers", () => ({ waitUntil }));

const freshness: Freshness = {
  freshMs: 1_000,
  staleMs: 10_000,
  timeoutMs: 100,
};

describe("cacheState", () => {
  it.each([
    { state: "expired", entry: undefined, now: 0 },
    { state: "fresh", entry: { fetchedAt: 0 }, now: 999 },
    { state: "stale", entry: { fetchedAt: 0 }, now: 1_000 },
    { state: "stale", entry: { fetchedAt: 0 }, now: 9_999 },
    { state: "expired", entry: { fetchedAt: 0 }, now: 10_000 },
  ] as const)("is $state at $now ms for $entry", ({ state, entry, now }) => {
    expect(cacheState(entry, now, freshness)).toBe(state);
  });
});

class MemoryCache {
  readonly entries = new Map<string, string>();
  async match(url: string) {
    const body = this.entries.get(url);
    return body === undefined ? undefined : new Response(body);
  }
  async put(url: string, response: Response) {
    this.entries.set(url, await response.text());
  }
}

let cache: MemoryCache;
let now: number;

function store(value: unknown, fetchedAt: number) {
  for (const url of cache.entries.keys())
    cache.entries.set(url, JSON.stringify({ value, fetchedAt }));
}

beforeEach(async () => {
  cache = new MemoryCache();
  now = 1_000_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubGlobal("caches", { default: cache });
  waitUntil.mockReset();
  await cached("source", freshness, async () => "first");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("cached", () => {
  it("stores the first answer of an empty cache", async () => {
    await expect(cached("source", freshness, async () => "next")).resolves.toBe(
      "first",
    );
  });

  it("answers a fresh entry without a fetch", async () => {
    const fetcher = vi.fn(async () => "next");
    await expect(cached("source", freshness, fetcher)).resolves.toBe("first");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("answers a stale entry at once and refreshes it in the background", async () => {
    now += 5_000;
    vi.setSystemTime(now);
    await expect(cached("source", freshness, async () => "next")).resolves.toBe(
      "first",
    );
    expect(waitUntil).toHaveBeenCalledOnce();
    await Promise.all(waitUntil.mock.calls.map(([refresh]) => refresh));
    await expect(
      cached("source", freshness, async () => "later"),
    ).resolves.toBe("next");
  });

  it("keeps a stale entry when its refresh fails", async () => {
    now += 5_000;
    vi.setSystemTime(now);
    await cached("source", freshness, async () => {
      throw new Error("offline");
    });
    await Promise.all(waitUntil.mock.calls.map(([refresh]) => refresh));
    now += 1;
    vi.setSystemTime(now);
    await expect(cached("source", freshness, async () => null)).resolves.toBe(
      "first",
    );
  });

  it("waits for a fetch when the entry is too old", async () => {
    store("first", now - 20_000);
    await expect(cached("source", freshness, async () => "next")).resolves.toBe(
      "next",
    );
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("answers the old value when the fetch of a too-old entry fails", async () => {
    store("first", now - 20_000);
    await expect(cached("source", freshness, async () => null)).resolves.toBe(
      "first",
    );
  });

  it("answers null when an empty cache's fetch fails", async () => {
    await expect(cached("other", freshness, async () => null)).resolves.toBe(
      null,
    );
  });

  it("aborts a fetch that outlasts its timeout", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("timeout")), ms);
      return controller.signal;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            ),
          ),
      ),
    );
    const answer = cached("slow", freshness, async (fetch) => {
      await fetch("https://example.com/");
      return "never";
    });
    const settled = expect(answer).resolves.toBe(null);
    await vi.advanceTimersByTimeAsync(freshness.timeoutMs);
    await settled;
  });
});
