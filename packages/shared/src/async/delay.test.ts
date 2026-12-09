// Copyright 2018-2026 the Deno authors. MIT license.
import { afterEach, describe, expect, it, vi } from "vitest";

import { delay } from "./delay.ts";

function expectDefaultAbortReason(reason: unknown) {
  expect(reason).toBeInstanceOf(DOMException);
  expect((reason as DOMException).name).toBe("AbortError");
}

async function isSettledAfter(
  promise: Promise<unknown>,
  ms: number,
): Promise<boolean> {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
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
    vi.useFakeTimers();
    const delayed = delay(100);
    expect(await isSettledAfter(delayed, 99)).toBe(false);
    expect(await isSettledAfter(delayed, 1)).toBe(true);
    expect(await delayed).toBeUndefined();
  });

  it("resolves at the next timer tick with ms = 0", async () => {
    vi.useFakeTimers();
    expect(await isSettledAfter(delay(0), 1)).toBe(true);
  });

  it("treats negative ms as 0", async () => {
    vi.useFakeTimers();
    expect(await isSettledAfter(delay(-100), 1)).toBe(true);
  });

  it("handles abort", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const { signal } = abort;
    const delayedPromise = delay(100, { signal });
    setTimeout(() => abort.abort(), 0);
    expect(await isSettledAfter(delayedPromise, 1)).toBe(true);
    expectDefaultAbortReason(await rejection(delayedPromise));
  });

  it.each([
    null,
    new Error("Timeout cancelled"),
    new DOMException("Timeout cancelled", "AbortError"),
    new DOMException("The signal has been aborted", "AbortError"),
  ])("rejects with the abort reason %s", async (reason) => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const { signal } = abort;
    const delayedPromise = delay(100, { signal });
    setTimeout(() => abort.abort(reason), 0);
    expect(await isSettledAfter(delayedPromise, 1)).toBe(true);
    expect(await rejection(delayedPromise)).toBe(reason);
  });

  it("rejects with the default reason when the abort reason is undefined", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const { signal } = abort;
    const delayedPromise = delay(100, { signal });
    setTimeout(() => abort.abort(), 0);
    expect(await isSettledAfter(delayedPromise, 1)).toBe(true);
    expectDefaultAbortReason(await rejection(delayedPromise));
  });

  it("handles non-aborted signal", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const { signal } = abort;
    const delayed = delay(100, { signal });
    expect(await isSettledAfter(delayed, 99)).toBe(false);
    expect(await isSettledAfter(delayed, 1)).toBe(true);
    expect(await delayed).toBeUndefined();
  });

  it("handles aborted signal after delay", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const { signal } = abort;
    const delayed = delay(100, { signal });
    expect(await isSettledAfter(delayed, 100)).toBe(true);
    abort.abort();
    expect(await delayed).toBeUndefined();
  });

  it("handles already aborted signal", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    abort.abort();
    const { signal } = abort;
    const delayed = delay(100, { signal });
    expect(await isSettledAfter(delayed, 0)).toBe(true);
    expectDefaultAbortReason(await rejection(delayed));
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
