import { Effect } from "effect";

import { ItemQueryStopped } from "@zotlit/db/item-query";
import { ItemQueryTimeLimit } from "@zotlit/item-query";
import type { QueryStop } from "@zotlit/item-query";

import {
  INVOCATION_WORK_LIMIT,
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
  let totalLeft = INVOCATION_WORK_LIMIT;
  let statements = 0;
  const check = pause.pipe(
    Effect.andThen(
      Effect.suspend(() => {
        if (cancelled()) return Effect.fail(ItemQueryStopped.make({}));
        left = QUERY_WORK_LIMIT;
        statements = 0;
        return Effect.void;
      }),
    ),
  );
  const rowPause = Effect.mapError(check, () =>
    ItemQueryTimeLimit.make({ limitMs: QUERY_TIME_LIMIT_MS }),
  );
  const due = () => left <= QUERY_WORK_LIMIT / 2;
  return {
    betweenRows: () => (due() ? rowPause : undefined),
    limitMs: QUERY_TIME_LIMIT_MS,
    charge: (units) => {
      left -= units;
      totalLeft -= units;
      if (left < 0 || totalLeft < 0) throw ItemQueryStopped.make({});
    },
    afterStatement: Effect.suspend(() =>
      ++statements >= QUERY_PAUSE_STATEMENTS || due() ? check : Effect.void,
    ),
  };
}
