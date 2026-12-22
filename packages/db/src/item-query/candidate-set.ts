import { Effect } from "effect";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import type { TagCandidateLeaf, KeysCandidateLeaf } from "./candidate-leaf.ts";
import { tagIDOf } from "./child-candidates.ts";
import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readItemIDs, readRows } from "./database.ts";
import { ITEM_ID_WINDOW_SIZE, itemIdWindow } from "./scan-page.ts";
import { libraryRowCount } from "./sql/libraryRowCount.sql";
import { maxItemID } from "./sql/maxItemID.sql";
import { textSweepWindow } from "./sql/textSweepWindow.sql";

import { jsonList } from "#queries/_shared.ts";

export interface RowCountWindow {
  readonly libraryID: number;
  readonly afterItemID: number;
}

export function countInWindows(
  countWindow: (
    window: RowCountWindow,
  ) => Effect.Effect<number, ItemQueryReaderError, ItemQueryDatabase>,
): (
  libraryID: number,
) => Effect.Effect<number, ItemQueryReaderError, ItemQueryDatabase> {
  return Effect.fnUntraced(function* (libraryID) {
    const lastItemID = yield* readMaxItemID;
    let rows = 0;
    for (
      let afterItemID = 0;
      afterItemID < lastItemID;
      afterItemID += ITEM_ID_WINDOW_SIZE
    )
      rows += yield* countWindow({ libraryID, afterItemID });
    return rows;
  });
}

export const readLibraryRowCount = countInWindows(
  ({ libraryID, afterItemID }) =>
    Effect.map(
      readRows(
        "library-row-count",
        libraryRowCount({ libraryID, ...itemIdWindow(afterItemID) }),
      ),
      (rows) => rows[0]?.rows ?? 0,
    ),
);

export type CandidateLeaf = SeekCandidateLeaf | TextSweepCandidateLeaf;

export interface TextSweepCandidateLeaf {
  readonly kind: "text-sweep";
  readonly fieldIDs: readonly number[];
  readonly pattern: string;
}

export type SeekCandidateLeaf =
  | TagCandidateLeaf
  | { readonly kind: "key"; readonly key: string }
  | KeysCandidateLeaf
  | {
      readonly kind: "field";
      readonly fieldIDs: readonly number[];
      readonly value: string;
    }
  | { readonly kind: "collection"; readonly collectionIDs: readonly number[] };

export function storedNumberOf(value: string): number | null {
  const number = Number(value);
  return Number.isNaN(number) || String(number) !== value ? null : number;
}

export function storedIntegerOf(value: string): bigint | null {
  try {
    const integer = BigInt(value);
    if (
      String(integer) === value &&
      integer >= -(2n ** 63n) &&
      integer < 2n ** 63n
    ) {
      return integer;
    }
  } catch {
    // The text does not name an INTEGER.
  }
  return null;
}

const storedValueKey = (value: Sql) =>
  sql`case typeof(${value}) when 'text' then substr(${value}, 1, 64) else ${value} end`;

/** The first term is the expression of the index `itemDataValuesKey` of the Web Library Replica. Zotero seeks the second one. */
const storedValueIs = (value: string | number | bigint | null) =>
  sql`(${storedValueKey(sql.raw("v.value"))} = ${storedValueKey(sql`${value}`)} and v.value = ${value})`;

function leafStatement(
  leaf: SeekCandidateLeaf,
  libraryID: number,
  afterItemID: number,
): Sql {
  const inLibrary = sql`+i.libraryID = ${libraryID} and i.itemID > ${afterItemID}`;
  switch (leaf.kind) {
    case "tag":
      return sql`select i.itemID from itemTags as it
        join items as i on i.itemID = it.itemID
        where it.tagID = ${tagIDOf(leaf.value)} and ${inLibrary}`;
    case "key":
    case "keys": {
      const hasKey =
        leaf.kind === "key"
          ? sql`i.key = ${leaf.key}`
          : sql`i.key in (select value from json_each(${jsonList(leaf.keys)}))`;
      return sql`select i.itemID from items as i
        where i.libraryID = ${libraryID} and i.itemID > ${afterItemID} and ${hasKey}`;
    }
    case "field":
      return sql`select distinct i.itemID from itemDataValues as v
        join itemData as d on d.valueID = +v.valueID
        join items as i on i.itemID = d.itemID
        where (${storedValueIs(leaf.value)}
            or ${storedValueIs(storedNumberOf(leaf.value))}
            or ${storedValueIs(storedIntegerOf(leaf.value))})
          and +d.fieldID in (select value from json_each(${jsonList(leaf.fieldIDs)}))
          and ${inLibrary}`;
    case "collection":
      return sql`select distinct i.itemID from collectionItems as ci
        join items as i on i.itemID = ci.itemID
        where ci.collectionID in (select value from json_each(${jsonList(leaf.collectionIDs)}))
          and ${inLibrary}`;
  }
}

export function readCandidateSet({
  libraryID,
  leaf,
  limit,
  afterItemID = 0,
}: {
  libraryID: number;
  leaf: SeekCandidateLeaf;
  limit: number;
  afterItemID?: number;
}): Effect.Effect<number[], ItemQueryReaderError, ItemQueryDatabase> {
  return readItemIDs(
    "candidate-set",
    sql<{
      itemID: number;
    }>`${leafStatement(leaf, libraryID, afterItemID)} order by i.itemID limit ${limit}`,
  );
}

export function readUnorderedCandidateSet({
  libraryID,
  leaf,
  limit,
}: {
  libraryID: number;
  leaf: SeekCandidateLeaf;
  limit: number;
}) {
  return readItemIDs(
    "parent-leaf-candidate-set",
    sql<{
      itemID: number;
    }>`${leafStatement(leaf, libraryID, 0)} limit ${limit}`,
  );
}

export const readMaxItemID = Effect.map(
  readRows("max-item-id", maxItemID()),
  (rows) => rows[0]?.itemID ?? 0,
);

export function readTextSweepWindow({
  leaf,
  ...page
}: {
  libraryID: number;
  leaf: TextSweepCandidateLeaf;
  afterItemID: number;
  limit: number;
}) {
  return readItemIDs(
    "text-sweep-window",
    textSweepWindow({
      ...page,
      ...itemIdWindow(page.afterItemID),
      fieldIDs: jsonList(leaf.fieldIDs),
      pattern: leaf.pattern,
    }),
  );
}
