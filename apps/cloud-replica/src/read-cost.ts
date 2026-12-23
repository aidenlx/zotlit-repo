import { Effect, Option, Predicate } from "effect";

import { ItemQueryDatabase, readMaxItemID } from "@zotlit/db/item-query";
import type { Connection } from "@zotlit/zotero-reads/worker/connection.ts";

import type { LibrarySize, ReadCost } from "./interface.ts";

export interface ReadCostRecorder {
  readonly cost: () => ReadCost;
  readonly note: (known: Partial<ReadCost>) => void;
  readonly meter: <Row>(read: () => Row[]) => Row[];
}

/** A count statement gives one row `{ rows }`, and read as many rows as it says. */
const rowsReadFor = (rows: readonly unknown[]) => {
  const [first] = rows;
  return Predicate.hasProperty(first, "rows") && Predicate.isNumber(first.rows)
    ? first.rows
    : rows.length;
};

export function recordReadCost(storeRowsRead: () => number): ReadCostRecorder {
  let cost: ReadCost = { rowsRead: 0, chunksRead: 0 };
  const note = (known: Partial<ReadCost>) => {
    cost = { ...cost, ...known };
  };
  return {
    cost: () => cost,
    note,
    meter: (read) => {
      const before = storeRowsRead();
      let rows = 0;
      try {
        const result = read();
        rows = rowsReadFor(result);
        return result;
      } finally {
        note({
          rowsRead: cost.rowsRead + rows,
          chunksRead: cost.chunksRead + storeRowsRead() - before,
        });
      }
    },
  };
}

const SIZES: readonly (readonly [below: number, size: LibrarySize])[] = [
  [1_000, "under 1k"],
  [10_000, "1k to 10k"],
  [50_000, "10k to 50k"],
  [100_000, "50k to 100k"],
];

/** Takes the highest item ID for the number of items, because a count reads the whole table. */
export const librarySizeOf = (connection: Connection["Service"]) =>
  connection.borrow.pipe(
    Effect.flatMap((client) =>
      Effect.provideService(readMaxItemID, ItemQueryDatabase, { client }),
    ),
    Effect.map(
      (items): LibrarySize =>
        SIZES.find(([below]) => items < below)?.[1] ?? "100k or more",
    ),
    Effect.scoped,
    Effect.option,
    Effect.map(Option.getOrUndefined),
  );
