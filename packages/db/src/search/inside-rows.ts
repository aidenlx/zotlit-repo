import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import type { TextIndex } from "./text-index.ts";
import type { InsideMatch } from "./unit-search.ts";

const matching = (table: string, match: string): Sql =>
  sql`select rowid as id from ${sql.identifier(table)} where ${sql.identifier(table)} match ${match}`;

/**
 * The row IDs that match each group of the search by a word, by the start of a word or by letters inside a word, with no excluded term, and that the first pass does not match.
 *
 * `rows` goes in a `from` clause with the name `e`, and `holds` in its `where` clause. In `order by e.id desc`, a `limit` stops the read of the ends table.
 */
export function insideRows(
  index: TextIndex & { readonly ends: string },
  { ends, words, either, excluded, strict }: InsideMatch,
): { readonly rows: Sql; readonly holds: Sql } {
  const inWords = (match: string) => sql`(${matching(index.words, match)})`;
  const oneOf = (group: InsideMatch["either"][number]) =>
    sql`${matching(index.ends, group.ends)} union ${matching(index.words, group.words)}`;
  const [first, ...others] = either;
  const [rows, rest] =
    ends === null
      ? [oneOf(first!), others]
      : [matching(index.ends, ends), either];
  // The + keeps each list out of the full-text query: as its constraint, SQLite runs that query one time for each row of the list.
  const tests = [
    ...(words === null ? [] : [sql`+e.id in ${inWords(words)}`]),
    ...rest.map((group) => sql`+e.id in (${oneOf(group)})`),
    ...(excluded === null ? [] : [sql`+e.id not in ${inWords(excluded)}`]),
    sql`+e.id not in ${inWords(strict)}`,
  ];
  return {
    rows: sql`(${rows}) as e`,
    holds: sql.join(tests, " and "),
  };
}
