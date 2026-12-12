import { Effect } from "effect";
import { constants } from "node:os";

import {
  desktopStateDir,
  EXIT_ADMISSION_BLOCKED,
  MEMORY_GATE_ADMITTED_ENV,
  passMemoryGateOrExit,
} from "./memory-gate.ts";
import { guardMessage } from "./memory-guard.ts";

export default async function setup(): Promise<void> {
  if (!(await Effect.runPromise(passMemoryGateOrExit()))) return;
  process.env[MEMORY_GATE_ADMITTED_ENV] = "1";
  process.once("SIGTERM", () => {
    const ended = guardMessage(desktopStateDir(), process.pid);
    if (ended) console.error(ended);
    process.exit(
      ended ? EXIT_ADMISSION_BLOCKED : 128 + constants.signals.SIGTERM,
    );
  });
}
