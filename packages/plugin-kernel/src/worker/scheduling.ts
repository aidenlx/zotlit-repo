import { MixedScheduler } from "effect/Scheduler";

export const scheduleWorkerTask = new MixedScheduler("async").setImmediate;
