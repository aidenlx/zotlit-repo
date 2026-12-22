import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { HYDRATE_CHUNK_SIZE } from "./hydrate-chunk.ts";
import { activitySignals } from "./sql/activitySignals.sql";

import { jsonList } from "#queries/_shared.ts";

export interface ActivitySignals {
  readonly added: number | null;
  readonly read: number | null;
  readonly note: number | null;
  readonly annotation: number | null;
}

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
    readRows(
      "activity-signals",
      activitySignals({ itemIDs: jsonList(itemIDs) }),
    ),
    (rows) => new Map(rows.map(({ itemID, ...signals }) => [itemID, signals])),
  );
}
