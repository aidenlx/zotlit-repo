import { sql } from "drizzle-orm";
import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { defineStatement } from "./database.ts";
import { HYDRATE_CHUNK_SIZE } from "./hydrate-chunk.ts";

import { activitySignals } from "#queries/index-items.ts";

export interface ActivitySignals {
  readonly added: number | null;
  readonly read: number | null;
  readonly note: number | null;
  readonly annotation: number | null;
}

const signalsStatement = defineStatement<{ itemIDs: string }>(
  "activity-signals",
)((db, { placeholder }) =>
  db
    .select({
      itemID: sql<number>`i.itemID`.mapWith(Number),
      ...activitySignals(sql.raw("i")),
    })
    .from(
      sql`json_each(${placeholder("itemIDs")}) as p cross join items as i on i.itemID = p.value`,
    ),
);

export function readActivitySignals(
  itemIDs: readonly number[],
): Effect.Effect<
  ReadonlyMap<number, ActivitySignals>,
  ItemQueryReaderError,
  ItemQueryDatabase
> {
  if (itemIDs.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query reads activity signals in hydrate chunks of at most ${HYDRATE_CHUNK_SIZE} Items`,
      new RangeError(
        `A hydrate chunk holds at most ${HYDRATE_CHUNK_SIZE} Items, not ${itemIDs.length}.`,
      ),
    );
  if (itemIDs.length === 0) return Effect.succeed(new Map());
  return Effect.map(
    signalsStatement.all({ itemIDs: JSON.stringify(itemIDs) }),
    (rows) => new Map(rows.map(({ itemID, ...signals }) => [itemID, signals])),
  );
}
