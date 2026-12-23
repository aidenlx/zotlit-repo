import type { ZoteroDatabase } from "#client/database.ts";

import { storedShapes } from "./sql/storedShapes.sql";

/** SQLite keeps the statement that made each table and index, with its first words in capitals. So an index of an earlier build shows itself with no version of its own. */
export function hasShapeOf(
  db: ZoteroDatabase,
  ddl: readonly string[],
): boolean {
  const stored = new Set(
    db.all(storedShapes()).map(({ sql }) => sql.toLowerCase()),
  );
  return ddl
    .map((statement) => statement.toLowerCase())
    .filter((statement) => statement.startsWith("create "))
    .every((statement) => stored.has(statement));
}
