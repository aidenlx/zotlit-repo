import { Effect } from "effect";

import { ItemQueryStopped } from "@zotlit/db/item-query";
import type { QueryStop } from "@zotlit/item-query";

import {
  QUERY_WORK_LIMIT,
  QUERY_YIELD_STATEMENTS,
  workLeftAfter,
} from "./limits.ts";

export interface ObjectQueryClock {
  /** The wall time since the call of the query. On Cloudflare it moves only after I/O. */
  readonly elapsedMs: () => number;
  readonly stopped: () => boolean;
}

/**
 * After each `QUERY_YIELD_STATEMENTS` statements the query waits for a timer of 1 ms, so that
 * another call to the object comes in and the clock moves.
 */
export function objectQueryStop(
  { elapsedMs, stopped }: ObjectQueryClock,
  limitMs: number,
): QueryStop {
  let left = QUERY_WORK_LIMIT;
  let statements = 0;
  const pause = Effect.sleep(1).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        if (stopped()) return Effect.fail(ItemQueryStopped.make({}));
        left = Math.min(left, workLeftAfter(elapsedMs()));
        return Effect.void;
      }),
    ),
  );
  return {
    limitMs,
    charge: (units) => {
      left -= units;
      if (left < 0) throw ItemQueryStopped.make({});
    },
    afterStatement: Effect.suspend(() =>
      ++statements % QUERY_YIELD_STATEMENTS === 0 ? pause : Effect.void,
    ),
  };
}
