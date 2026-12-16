import { Effect } from "effect";

import { ItemQueryStopped } from "@zotlit/db/item-query";
import type { QueryStop } from "@zotlit/item-query";

import {
  QUERY_TIME_LIMIT_MS,
  QUERY_WORK_LIMIT,
  QUERY_PAUSE_STATEMENTS,
} from "./limits.ts";

const pause = Effect.callback<void>((resume) => {
  const timer = setTimeout(() => resume(Effect.void), 0);
  return Effect.sync(() => clearTimeout(timer));
});

export function objectQueryStop(cancelled: () => boolean): QueryStop {
  let left = QUERY_WORK_LIMIT;
  let statements = 0;
  const check = pause.pipe(
    Effect.andThen(
      Effect.suspend(() =>
        cancelled() ? Effect.fail(ItemQueryStopped.make({})) : Effect.void,
      ),
    ),
  );
  return {
    limitMs: QUERY_TIME_LIMIT_MS,
    charge: (units) => {
      left -= units;
      if (left < 0) throw ItemQueryStopped.make({});
    },
    afterStatement: Effect.suspend(() =>
      ++statements % QUERY_PAUSE_STATEMENTS === 0 ? check : Effect.void,
    ),
  };
}
