import { delay } from "@zotlit/shared/async";

import { benchmarkTime } from "./clock.ts";

export async function prepareEditorInput(
  text: string,
  lookup: (text: string, signal: AbortSignal) => Promise<boolean>,
) {
  const letters = Array.from(text);
  const prefixCalls: Promise<void>[] = [];
  let controller: AbortController | undefined;
  let cancelled = 0;
  let completed = 0;
  let errors = 0;
  for (const remaining of [2, 1]) {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    prefixCalls.push(
      lookup(letters.slice(0, -remaining).join(""), signal).then(
        () => {
          if (signal.aborted) cancelled++;
          else completed++;
        },
        () => {
          if (signal.aborted) cancelled++;
          else errors++;
        },
      ),
    );
    await delay(120);
  }
  return async () => {
    const start = benchmarkTime();
    controller?.abort();
    const correct = await lookup(text, new AbortController().signal).catch(
      () => false,
    );
    const end = benchmarkTime();
    await Promise.all(prefixCalls);
    return { start, end, correct, cancelled, completed, errors };
  };
}
