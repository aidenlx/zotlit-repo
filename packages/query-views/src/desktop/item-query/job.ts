import { nodeQueryMeter } from "./node-meter.ts";

import { makeQueryJobRunner } from "#worker/item-query/job.ts";
import { DESKTOP_QUERY_WORK_LIMIT } from "#worker/item-query/work-limits.ts";

export const queryJobRunner = makeQueryJobRunner({
  meter: nodeQueryMeter,
  workLimit: DESKTOP_QUERY_WORK_LIMIT,
});
