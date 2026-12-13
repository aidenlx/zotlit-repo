import { Effect } from "effect";

import {
  MEMORY_GATE_ADMITTED_ENV,
  passMemoryGateOrExit,
} from "./memory-gate.ts";
import { testDefaults } from "./vitest.base.ts";

/** Vitest passes its TestProject; the gate reads only the workers of the run. */
interface GateProject {
  readonly globalConfig?: { readonly maxWorkers?: number };
}

export default async function setup(project?: GateProject): Promise<void> {
  const width = project?.globalConfig?.maxWorkers ?? testDefaults.maxWorkers;
  if (!(await Effect.runPromise(passMemoryGateOrExit({ width })))) return;
  process.env[MEMORY_GATE_ADMITTED_ENV] = "1";
}
