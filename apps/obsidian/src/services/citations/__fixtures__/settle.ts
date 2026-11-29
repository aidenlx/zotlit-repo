import { delay } from "@std/async";
import { DateTime, Duration } from "effect";
import { act } from "preact/test-utils";

export async function settleOn(
  changed: () => Promise<void>,
  check: () => void,
  timeoutMs: number,
): Promise<void> {
  const deadline = DateTime.add(DateTime.nowUnsafe(), {
    milliseconds: timeoutMs,
  });
  for (;;) {
    const next = changed();
    try {
      check();
      return;
    } catch (failure) {
      const left = Duration.toMillis(
        DateTime.distance(DateTime.nowUnsafe(), deadline),
      );
      if (left <= 0) throw failure;
      await Promise.race([next, delay(left)]);
      await act(async () => {});
    }
  }
}
