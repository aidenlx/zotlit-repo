import type { SqliteDriver } from "#database.ts";
import type { SqlValue } from "#sql.ts";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import { safeInteger } from "#database.ts";

type Row = Record<string, unknown>;

export function nodeDriver(sqlite: DatabaseSync): SqliteDriver {
  const statements = new Map<string, StatementSync>();
  const statement = (text: string): StatementSync => {
    let held = statements.get(text);
    if (!held) {
      held = sqlite.prepare(text);
      held.setReadBigInts(true);
      statements.set(text, held);
    }
    return held;
  };
  const plain = (row: Row): Row => {
    const read: Row = {};
    for (const name in row) {
      const value = row[name];
      read[name] = typeof value === "bigint" ? safeInteger(value) : value;
    }
    return read;
  };
  const bound = (values: readonly SqlValue[]) => values as SqlValue[];
  return {
    all: (text, values) =>
      statement(text)
        .all(...bound(values))
        .map(plain),
    get: (text, values) => {
      const row = statement(text).get(...bound(values));
      return row && plain(row);
    },
    run: (text, values) => {
      const { changes, lastInsertRowid } = statement(text).run(
        ...bound(values),
      );
      return {
        changes: safeInteger(changes),
        lastInsertRowid: safeInteger(lastInsertRowid),
      };
    },
  };
}
