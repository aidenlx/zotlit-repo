import { Effect } from "effect";

import type { MemoryGateOptions } from "@zotlit/config/memory-gate";
import { passMemoryGateOrExit } from "@zotlit/config/memory-gate";

export function admitMemoryRun(
  options: Pick<MemoryGateOptions, "alone"> = {},
): Promise<boolean> {
  return Effect.runPromise(passMemoryGateOrExit(options));
}
