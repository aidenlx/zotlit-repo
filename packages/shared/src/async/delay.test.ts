// Copyright 2018-2026 the Deno authors. MIT license.
import { afterEach, describe, expect, it, vi } from "vitest";

import { delay } from "./delay.ts";

function now(): number {
  return Temporal.Now.instant().epochMilliseconds;
}

function expectDefaultAbortReason(reason: unknown) {
  expect(reason).toBeInstanceOf(DOMException);
  expect((reason as DOMException).name).toBe("AbortError");
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (reason) {
    return reason;
  }
  throw new Error("Expected the promise to reject");
}

describe("delay()", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves after the delay", async () => {
    const start = now();
    const resolved = await delay(100);
    const diff = now() - start;
    expect(resolved).toBeUndefined();
    expect(diff).toBeGreaterThanOrEqual(100);
  });

  it("resolves immediately with ms = 0", async () => {
    const start = now();
    await delay(0);
    const diff = now() - start;
    expect(diff).toBeLessThan(50);
  });

  it("treats negative ms as 0", async () => {
    const start = now();
    await delay(-100);
    const diff = now() - start;
    expect(diff).toBeLessThan(50);
  });

  it("handles abort", async () => {
    const start = now();
    const abort = new AbortController();
    const { signal } = abort;
    const delayedPromise = delay(100, { signal });
    setTimeout(() => abort.abort(), 0);
    const cause = await rejection(delayedPromise);
    const diff = now() - start;
    expect(diff).toBeLessThan(100);
    expectDefaultAbortReason(cause);
  });

  it.each([
    null,
    new Error("Timeout cancelled"),
    new DOMException("Timeout cancelled", "AbortError"),
    new DOMException("The signal has been aborted", "AbortError"),
  ])("rejects with the abort reason %s", async (reason) => {
    const start = now();
    const abort = new AbortController();
    const { signal } = abort;
    const delayedPromise = delay(100, { signal });
    setTimeout(() => abort.abort(reason), 0);
    const cause = await rejection(delayedPromise);
    const diff = now() - start;
    expect(diff).toBeLessThan(100);
    expect(cause).toBe(reason);
  });

  it("rejects with the default reason when the abort reason is undefined", async () => {
    const start = now();
    const abort = new AbortController();
    const { signal } = abort;
    const delayedPromise = delay(100, { signal });
    setTimeout(() => abort.abort(), 0);
    const cause = await rejection(delayedPromise);
    const diff = now() - start;
    expect(diff).toBeLessThan(100);
    expectDefaultAbortReason(cause);
  });

  it("handles non-aborted signal", async () => {
    const start = now();
    const abort = new AbortController();
    const { signal } = abort;
    const resolved = await delay(100, { signal });
    const diff = now() - start;
    expect(resolved).toBeUndefined();
    expect(diff).toBeGreaterThanOrEqual(100);
  });

  it("handles aborted signal after delay", async () => {
    const start = now();
    const abort = new AbortController();
    const { signal } = abort;
    const resolved = await delay(100, { signal });
    abort.abort();
    const diff = now() - start;
    expect(resolved).toBeUndefined();
    expect(diff).toBeGreaterThanOrEqual(100);
  });

  it("handles already aborted signal", async () => {
    const start = now();
    const abort = new AbortController();
    abort.abort();
    const { signal } = abort;
    const cause = await rejection(delay(100, { signal }));
    const diff = now() - start;
    expect(diff).toBeLessThan(100);
    expectDefaultAbortReason(cause);
  });

  it.each([0x7fffffff, 0x80000000, Number.MAX_SAFE_INTEGER, Infinity])(
    "doesn't resolve early with ms = %d",
    async (bigNum) => {
      const winner = await Promise.race(
        [1, bigNum].map((n) => delay(n).then(() => n)),
      );
      expect(winner).toBe(1);
    },
  );

  it("handles abort with ms > 0x7fffffff", async () => {
    const abort = new AbortController();
    const { signal } = abort;
    const delayedPromise = delay(Number.MAX_SAFE_INTEGER, { signal });
    setTimeout(() => abort.abort(), 10);
    const cause = await rejection(delayedPromise);
    expectDefaultAbortReason(cause);
  });

  it("runs to completion with ms > 0x7fffffff", async () => {
    vi.useFakeTimers({ now: 0 });
    let done = false;
    const delayed = delay(2 ** 32).finally(() => {
      done = true;
    });
    while (!done) await vi.advanceTimersByTimeAsync(2 ** 30);
    await delayed;
    expect(vi.getMockedSystemTime()!.getTime()).toBe(2 ** 32);
  });
});
