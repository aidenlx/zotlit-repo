import { Effect } from "effect";

import { Sql, sql } from "@zotlit/sqlite";

import type { TagCandidateLeaf } from "./candidate-leaf.ts";
import type { ItemQueryReader } from "./database.ts";
import { readItemIDs } from "./database.ts";

import { jsonList } from "#queries/_shared.ts";

export const tagIDOf = (name: string): Sql =>
  sql`(select tagID from tags where name = ${name})`;

export const childHasKey = (libraryID: number, keys: readonly string[]): Sql =>
  sql`c.itemID in (select itemID from items
    where libraryID = ${libraryID} and key in (select value from json_each(${jsonList(keys)})))`;

interface Row {
  readonly itemID: number;
}

/**
 * The IDs of the Attachments or the Annotations of one Library that `match`
 * keeps, in their order. `from` names the child table `c` and its `items` row `i`.
 */
export const readChildCandidates = Effect.fnUntraced(function* ({
  reader,
  from,
  match,
  libraryID,
  limit,
  afterItemID,
}: {
  reader: ItemQueryReader;
  from: Sql;
  match: TagCandidateLeaf | Sql;
  libraryID: number;
  limit: number;
  afterItemID: number;
}) {
  if (match instanceof Sql)
    return yield* readItemIDs(
      reader,
      sql<Row>`select i.itemID ${from}
      where +i.libraryID = ${libraryID} and c.itemID > ${afterItemID} and ${match}
      order by c.itemID limit ${limit}`,
    );
  const tagged = sql`select i.itemID ${from}
    join itemTags as it on it.itemID = i.itemID
    where +i.libraryID = ${libraryID} and it.itemID > ${afterItemID}`;
  const tagID = tagIDOf(match.value);
  const rare = yield* readItemIDs(
    reader,
    sql<Row>`${tagged} and it.tagID = ${tagID} limit ${limit + 1}`,
  );
  if (rare.length <= limit) return rare.sort((a, b) => a - b);
  // The + keeps SQLite off the tag index for a common tag: it reads in Item ID order, so the limit ends the read.
  return yield* readItemIDs(
    reader,
    sql<Row>`${tagged} and +it.tagID = ${tagID} order by it.itemID limit ${limit}`,
  );
});
