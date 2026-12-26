import type {
  BindableValue,
  Database,
  PreparedStatement,
  Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";

import type { SqliteDriver } from "./database.ts";
import { safeInteger } from "./database.ts";
import type { SqlValue } from "./sql.ts";

export interface SqliteWasmConnection {
  readonly sqlite3: Sqlite3Static;
  database(): Database;
  statementFailure(error: unknown): unknown;
  statement(sql: string): PreparedStatement;
  release(sql: string, statement: PreparedStatement): void;
}

interface ColumnExports {
  sqlite3_column_type(statement: number, index: number): number;
  sqlite3_column_int64(statement: number, index: number): bigint;
  sqlite3_column_double(statement: number, index: number): number;
  sqlite3_column_text(statement: number, index: number): number;
  sqlite3_column_bytes(statement: number, index: number): number;
}

function columnExports(exports: unknown): ColumnExports {
  return exports as ColumnExports;
}

const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** Decodes a text by its byte length, so that a text that holds U+0000 or starts with U+FEFF is read whole. */
function heapText(heap: Uint8Array, start: number, bytes: number): string {
  const end = start + bytes;
  return UTF8.decode(
    typeof SharedArrayBuffer !== "undefined" &&
      heap.buffer instanceof SharedArrayBuffer
      ? heap.slice(start, end)
      : heap.subarray(start, end),
  );
}

export function wasmDriver(connection: SqliteWasmConnection): SqliteDriver {
  const { capi, wasm } = connection.sqlite3;
  const engine = columnExports(wasm.exports);

  const use = <R>(
    text: string,
    values: readonly SqlValue[],
    read: (statement: PreparedStatement) => R,
  ): R => {
    try {
      const statement = connection.statement(text);
      try {
        if (values.length > 0) statement.bind(values as BindableValue[]);
        return read(statement);
      } finally {
        connection.release(text, statement);
      }
    } catch (error) {
      throw connection.statementFailure(error);
    }
  };

  const column = (statement: PreparedStatement, index: number) => {
    const pointer = statement.pointer as number;
    switch (engine.sqlite3_column_type(pointer, index)) {
      case capi.SQLITE_NULL:
        return null;
      case capi.SQLITE_INTEGER:
        return safeInteger(engine.sqlite3_column_int64(pointer, index));
      case capi.SQLITE_FLOAT:
        return engine.sqlite3_column_double(pointer, index);
      case capi.SQLITE_TEXT: {
        const start = engine.sqlite3_column_text(pointer, index);
        return heapText(
          wasm.heap8u(),
          start,
          engine.sqlite3_column_bytes(pointer, index),
        );
      }
      default:
        return statement.get(index);
    }
  };

  /** `pragma incremental_vacuum` gives rows with no column, and `getColumnNames` throws for them. */
  const columnNames = (statement: PreparedStatement) =>
    statement.columnCount === 0 ? [] : statement.getColumnNames();

  const row = (statement: PreparedStatement, names: readonly string[]) => {
    const read: Record<string, unknown> = {};
    for (const [index, name] of names.entries())
      read[name] = column(statement, index);
    return read;
  };

  return {
    all: (text, values) =>
      use(text, values, (statement) => {
        const rows: Record<string, unknown>[] = [];
        let names: string[] | undefined;
        while (statement.step()) {
          names ??= columnNames(statement);
          rows.push(row(statement, names));
        }
        return rows;
      }),
    get: (text, values) =>
      use(text, values, (statement) =>
        statement.step() ? row(statement, columnNames(statement)) : undefined,
      ),
    run: (text, values) =>
      use(text, values, (statement) => {
        while (statement.step());
        const database = connection.database();
        return {
          changes: database.changes(),
          lastInsertRowid: safeInteger(
            capi.sqlite3_last_insert_rowid(database),
          ),
        };
      }),
  };
}
