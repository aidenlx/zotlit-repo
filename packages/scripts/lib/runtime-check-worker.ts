import { parentPort, workerData } from "node:worker_threads";

import type { RuntimePlan } from "./runtime-check.ts";
import { runtimeCheckSync } from "./runtime-check.ts";

const { workspaceRoot, plan } = workerData as {
  readonly workspaceRoot: string;
  readonly plan: RuntimePlan;
};
parentPort!.postMessage(runtimeCheckSync(workspaceRoot, plan));
