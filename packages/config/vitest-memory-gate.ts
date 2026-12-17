import { Effect } from "effect";

import {
  MEMORY_GATE_ADMITTED_ENV,
  passMemoryGateOrExit,
} from "./memory-gate.ts";
import { testDefaults } from "./vitest.base.ts";

/** Vitest passes its TestProject; the gate reads only the workers and the test files of the run. */
export interface GateProject {
  readonly globalConfig?: { readonly maxWorkers?: number };
  readonly vitest?: { readonly state?: { readonly getPaths: () => string[] } };
}

/** The CPU slots of a Vitest run: one for its main process and one for each test file, at most its workers. A run that names no files takes all its workers. */
export function vitestRunWidth(project?: GateProject): number {
  const workers = project?.globalConfig?.maxWorkers ?? testDefaults.maxWorkers;
  const files = project?.vitest?.state?.getPaths().length ?? 0;
  return files === 0 ? workers : Math.min(workers, files + 1);
}

export default async function setup(project?: GateProject): Promise<void> {
  const width = vitestRunWidth(project);
  if (!(await Effect.runPromise(passMemoryGateOrExit({ width })))) return;
  process.env[MEMORY_GATE_ADMITTED_ENV] = "1";
}
