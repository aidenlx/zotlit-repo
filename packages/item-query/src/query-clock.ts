import { Clock, Context, Effect } from "effect";

import type { WorkMeter } from "./work-budget.ts";
import { ItemQueryWorkLimit, workMeter } from "./work-budget.ts";

export const QueryTimeZone = Context.Reference<string>(
  "@zotlit/item-query/QueryTimeZone",
  { defaultValue: () => Temporal.Now.timeZoneId() },
);

export interface QueryClock {
  readonly now: Temporal.Instant;
  readonly timeZone: string;
  readonly work?: WorkMeter;
}

export const readQueryClock: Effect.Effect<QueryClock> = Effect.gen(
  function* () {
    const millis = yield* Clock.currentTimeMillis;
    const timeZone = yield* QueryTimeZone;
    const limit = yield* ItemQueryWorkLimit;
    return {
      now: Temporal.Instant.fromEpochMilliseconds(millis),
      timeZone,
      ...(limit !== undefined && { work: workMeter(limit) }),
    };
  },
);
