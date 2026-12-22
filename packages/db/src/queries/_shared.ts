import type { ZoteroDatabase } from "#client/database.ts";

import type { Sql } from "@zotlit/sqlite";

export function jsonList(values: readonly (string | number)[]): string {
  return JSON.stringify([...new Set(values)]);
}

/**
 * Reads the rows of a list of keys in one statement, and gives those of each
 * key in the order of `keys`. A key that comes twice gives its rows twice, and
 * an empty list runs no statement. `sort` orders the rows of one key.
 */
export function readByKeys<K extends string | number, Row>(
  db: ZoteroDatabase,
  keys: readonly K[],
  {
    statement,
    keyOf,
    sort,
  }: {
    statement: (keys: string) => Sql<Row>;
    keyOf: (row: NoInfer<Row>) => K;
    sort?: (a: NoInfer<Row>, b: NoInfer<Row>) => number;
  },
): Row[] {
  if (keys.length === 0) return [];
  const rows = db.all(statement(jsonList(keys)));
  if (sort) rows.sort(sort);
  const byKey = Map.groupBy(rows, keyOf);
  return keys.flatMap((key) => byKey.get(key) ?? []);
}

/** Zotero stores a field value as text, an integer or a real. */
export function fieldText(value: unknown): string | null {
  if (value === null || typeof value === "string") return value;
  return (value as number | bigint).toString();
}
