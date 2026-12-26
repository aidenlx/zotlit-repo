import { delay } from "@zotlit/shared/async";

export async function settleOn(
  changed: () => Promise<void>,
  check: () => void,
  timeoutMs: number,
): Promise<void> {
  let ended = false;
  const timeout = delay(timeoutMs).then(() => {
    ended = true;
  });
  for (;;) {
    const next = changed();
    try {
      check();
      return;
    } catch (failure) {
      if (ended) throw failure;
      await Promise.race([next, timeout]);
    }
  }
}
