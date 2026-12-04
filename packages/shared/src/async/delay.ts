// Copyright 2018-2026 the Deno authors. MIT license.

export interface DelayOptions {
  signal?: AbortSignal;
}

export async function delay(
  ms: number,
  options: DelayOptions = {},
): Promise<void> {
  const { signal } = options;
  signal?.throwIfAborted();
  const aborted = await new Promise<boolean>((resolve) => {
    const abort = () => {
      clearTimeout(+i);
      resolve(true);
    };
    const done = () => {
      signal?.removeEventListener("abort", abort);
      resolve(false);
    };
    const i = setArbitraryLengthTimeout(done, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
  if (aborted) signal?.throwIfAborted();
}

const I32_MAX = 2 ** 31 - 1;

function setArbitraryLengthTimeout(
  callback: () => void,
  ms: number,
): { valueOf(): number } {
  const nonNegative = Math.max(ms, 0);
  let remaining = Math.trunc(Number.isNaN(nonNegative) ? 0 : nonNegative);

  if (remaining <= I32_MAX) {
    const id = Number(setTimeout(callback, remaining));
    return { valueOf: () => id };
  }

  let timeoutId: number;

  const queueTimeout = () => {
    if (remaining > I32_MAX) {
      remaining -= I32_MAX;
      timeoutId = Number(setTimeout(queueTimeout, I32_MAX));
    } else {
      timeoutId = Number(setTimeout(callback, remaining));
    }
  };

  queueTimeout();

  return { valueOf: () => timeoutId };
}
