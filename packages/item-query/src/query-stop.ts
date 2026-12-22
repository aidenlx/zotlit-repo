import { Context, Effect, Schema } from "effect";

import { ItemQueryStopped } from "@zotlit/db/item-query";

import type { WorkMeter } from "./work-budget.ts";

/**
 * How a host stops one query. The evaluator charges the work units of each step to it, and the
 * readers run `afterStatement` after each SQL statement. `charge` throws and `afterStatement`
 * fails with `ItemQueryStopped` when the query must stop.
 */
export interface QueryStop extends WorkMeter {
  readonly limitMs: number;
  readonly betweenRows?: () =>
    | Effect.Effect<void, ItemQueryTimeLimit>
    | undefined;
  readonly afterStatement: Effect.Effect<void, ItemQueryStopped>;
  /** Runs the step of the host between the scan and the rows of the answer. The time of the step does not count against the rows. */
  readonly uncounted?: <A, E, R>(
    run: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

export const ItemQueryStop = Context.Reference<(() => QueryStop) | undefined>(
  "@zotlit/item-query/ItemQueryStop",
  { defaultValue: () => undefined },
);

/**
 * Stops a query after `limitMs` of wall time, on a host whose clock moves while a task runs.
 */
export function deadlineStop(
  limitMs: number,
  now: () => number = () => performance.now(),
): QueryStop {
  let deadline = now() + limitMs;
  let charges = 0;
  return {
    limitMs,
    charge: () => {
      if ((++charges & 15) === 0 && now() > deadline)
        throw ItemQueryStopped.make({});
    },
    afterStatement: Effect.suspend(() =>
      now() > deadline ? Effect.fail(ItemQueryStopped.make({})) : Effect.void,
    ),
    uncounted: (run) =>
      Effect.suspend(() => {
        const left = deadline - now();
        return Effect.ensuring(
          run,
          Effect.sync(() => {
            deadline = now() + left;
          }),
        );
      }),
  };
}

export class ItemQueryTimeLimit extends Schema.TaggedError<
  ItemQueryTimeLimit,
  { readonly brand: unique symbol }
>()("ItemQueryTimeLimit", { limitMs: Schema.Finite }) {
  override get message() {
    return `The query did not end within ${this.limitMs / 1000} s, the time that this host gives one query, so it stopped and gave no rows.`;
  }
}
