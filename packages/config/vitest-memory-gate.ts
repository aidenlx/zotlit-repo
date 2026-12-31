import { Effect } from "effect";

import type { VitestSelection } from "./focused-run.ts";
import { refuseFullRun, unfocusedVitestRun } from "./focused-run.ts";
import {
  MEMORY_GATE_ADMITTED_ENV,
  passMemoryGateOrExit,
} from "./memory-gate.ts";
import { TEST_WORKERS } from "./vitest.base.ts";

export interface GateProject {
  readonly globalConfig?: { readonly maxWorkers?: number };
  readonly vitest?: VitestSelection & {
    readonly state?: { readonly getPaths: () => string[] };
  };
}

/** The CPU slots of a Vitest run: one for its main process and one for each test file, at most its workers. A run that names no files takes all its workers. */
export function vitestRunWidth(project?: GateProject): number {
  const workers = project?.globalConfig?.maxWorkers ?? TEST_WORKERS;
  const files = project?.vitest?.state?.getPaths().length ?? 0;
  return files === 0 ? workers : Math.min(workers, files + 1);
}

export default async function setup(project?: GateProject): Promise<void> {
  const unfocused = project?.vitest && unfocusedVitestRun(project.vitest);
  if (unfocused) refuseFullRun(unfocused);
  const width = vitestRunWidth(project);
  if (!(await Effect.runPromise(passMemoryGateOrExit({ width })))) return;
  process.env[MEMORY_GATE_ADMITTED_ENV] = "1";
}
