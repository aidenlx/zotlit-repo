import * as Context from "effect/Context";
import { Scheduler } from "effect/Scheduler";
import * as Tracer from "effect/Tracer";

import { browserScheduler } from "./browser-scheduler.ts";
import { logServices } from "./effect-log.ts";

export const runtimeServices = logServices.pipe(
  Context.add(Scheduler, browserScheduler),
  // Zotero and the release hosts get no trace headers.
  Context.add(Tracer.DisablePropagation, true),
);
