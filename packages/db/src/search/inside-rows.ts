import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import type { TextIndex } from "./text-index.ts";
import type { InsideMatch } from "./unit-search.ts";

const matching = (table: string, match: string): Sql =>
  sql`select rowid as id from ${sql.identifier(table)} where ${sql.identifier(table)} match ${match}`;

/**
 * The row IDs of the inside hits (`InsideMatch`), the largest first, for a `from` clause.
 *
 * FTS5 gives each list in the order of the row IDs, so SQLite compares the lists while it reads them: it sorts only the list of an `either` group, and a `limit` of the caller stops the read of the others. This needs the order in this query, and the `limit -1` keeps SQLite from dropping it. An `order by` of the caller reads all rows first.
 */
export function insideRows(
  index: TextIndex & { readonly ends: string },
  { ends, words, either, excluded, strict }: InsideMatch,
): Sql {
  const lists = [
    ...(ends === null ? [] : [matching(index.ends, ends)]),
    ...(words === null ? [] : [matching(index.words, words)]),
    ...either.map(
      (group) =>
        sql`select id from (${matching(index.ends, group.ends)} union ${matching(index.words, group.words)})`,
    ),
  ];
  const without = [
    typeof strict === "string"
      ? matching(index.words, strict)
      : sql`select value from json_each(${JSON.stringify(strict)})`,
    ...(excluded === null ? [] : [matching(index.words, excluded)]),
  ];
  return sql`(${sql.join([sql.join(lists, " intersect "), ...without], " except ")} order by id desc limit -1)`;
}
