import type {
  BindableValue,
  Database,
  PreparedStatement,
  Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import type {
  AnyRelations,
  DrizzleTypeError,
  Logger,
  Query,
} from "drizzle-orm";
import { entityKind, NoopLogger, sql } from "drizzle-orm";
import type {
  SQLiteAsyncPreparedQueryConfig,
  SQLiteDialect,
  SQLiteExecuteMethod,
  SQLiteQueryExecutors,
  SQLiteTransactionConfig,
} from "drizzle-orm/sqlite-core";
import {
  SQLiteAsyncPreparedQuery,
  SQLiteAsyncSession,
  SQLiteAsyncTransaction,
} from "drizzle-orm/sqlite-core";

import { sqliteError } from "./errors.ts";

export interface SqliteWasmRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqliteWasmConnection {
  readonly sqlite3: Sqlite3Static;
  database(): Database;
  statementFailure(error: unknown): unknown;
  statement(sql: string): PreparedStatement;
  release(sql: string, statement: PreparedStatement): void;
}

export interface SqliteWasmSessionOptions<TRelations extends AnyRelations> {
  connection: SqliteWasmConnection;
  relations: TRelations;
  logger?: Logger | undefined;
  paramsInErrors?: boolean | undefined;
}

type PreparedQueryConfig = Omit<
  SQLiteAsyncPreparedQueryConfig,
  "statement" | "run"
>;

type Row = unknown[] | Record<string, unknown>;

interface ColumnExports {
  sqlite3_column_type(statement: number, index: number): number;
  sqlite3_column_int64(statement: number, index: number): bigint;
  sqlite3_column_double(statement: number, index: number): number;
  sqlite3_column_text(statement: number, index: number): number;
  sqlite3_column_bytes(statement: number, index: number): number;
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

function columnExports(exports: unknown): ColumnExports {
  return exports as ColumnExports;
}

function runKeepingError(rollback: () => unknown): void {
  try {
    rollback();
  } catch {
    return;
  }
}

function safeInteger(value: bigint): number | bigint {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}

export class SqliteWasmSession<
  TRelations extends AnyRelations,
> extends SQLiteAsyncSession<"sync", SqliteWasmRunResult, TRelations> {
  static override readonly [entityKind]: string = "SqliteWasmSession";

  readonly #connection: SqliteWasmConnection;
  readonly #relations: TRelations;
  readonly #paramsInErrors: boolean | undefined;
  readonly #logger: Logger;

  constructor(
    dialect: SQLiteDialect,
    options: SqliteWasmSessionOptions<TRelations>,
  ) {
    super(dialect, "sync");
    this.#connection = options.connection;
    this.#relations = options.relations;
    this.#paramsInErrors = options.paramsInErrors;
    this.#logger = options.logger ?? new NoopLogger();
  }

  prepareQuery<T extends Omit<PreparedQueryConfig, "run">>(
    query: Query,
    mode: "arrays" | "objects" | "raw",
    _prepare: boolean,
    executeMethod?: SQLiteExecuteMethod,
    mapper?: (rows: unknown[]) => unknown,
  ): SQLiteAsyncPreparedQuery<T & { run: SqliteWasmRunResult }> {
    const connection = this.#connection;
    const { capi, wasm } = connection.sqlite3;
    const engine = columnExports(wasm.exports);
    const readBigInts = mapper !== undefined;

    const use = <R>(
      params: unknown[],
      read: (statement: PreparedStatement) => R,
    ): R => {
      try {
        const statement = connection.statement(query.sql);
        try {
          if (params.length > 0) statement.bind(params as BindableValue[]);
          return read(statement);
        } finally {
          connection.release(query.sql, statement);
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
        case capi.SQLITE_INTEGER: {
          const value = engine.sqlite3_column_int64(pointer, index);
          return readBigInts ? value : safeInteger(value);
        }
        case capi.SQLITE_FLOAT:
          return engine.sqlite3_column_double(pointer, index);
        case capi.SQLITE_TEXT: {
          const text = engine.sqlite3_column_text(pointer, index);
          return heapText(
            wasm.heap8u(),
            text,
            engine.sqlite3_column_bytes(pointer, index),
          );
        }
        default:
          return statement.get(index);
      }
    };

    const row = (statement: PreparedStatement, names: string[]): Row => {
      if (mode === "arrays") {
        return names.map((_, index) => column(statement, index));
      }
      const object: Record<string, unknown> = {};
      for (const [index, name] of names.entries()) {
        object[name] = column(statement, index);
      }
      return object;
    };

    const executors: SQLiteQueryExecutors<"sync"> = {
      all: (params) =>
        use(params, (statement) => {
          const rows: Row[] = [];
          let names: string[] | undefined;
          while (statement.step()) {
            names ??= statement.getColumnNames();
            rows.push(row(statement, names));
          }
          return rows;
        }),
      get: (params) =>
        use(params, (statement) =>
          statement.step()
            ? row(statement, statement.getColumnNames())
            : undefined,
        ),
      run: (params) =>
        use(params, (statement): SqliteWasmRunResult => {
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

    return new SQLiteAsyncPreparedQuery(
      "sync",
      executeMethod,
      executors,
      query,
      mapper,
      mode,
      this.#logger,
      this.#paramsInErrors,
    );
  }

  override transaction<T>(
    transaction: (tx: SqliteWasmTransaction<TRelations>) => T,
    config: SQLiteTransactionConfig = {},
  ): T {
    if (config.behavior === "concurrent") {
      const { sqlite3 } = this.#connection;
      throw sqliteError(
        sqlite3,
        sqlite3.capi.SQLITE_MISUSE,
        "Concurrent transactions are not supported by driver",
      );
    }
    const tx = new SqliteWasmTransaction(
      "sync",
      this.dialect,
      this,
      this.#relations,
    );
    this.run(sql.raw(`begin${config.behavior ? ` ${config.behavior}` : ""}`));
    try {
      const result = transaction(tx);
      this.run(sql`commit`);
      return result;
    } catch (error) {
      runKeepingError(() => this.run(sql`rollback`));
      throw error;
    }
  }
}

export class SqliteWasmTransaction<
  TRelations extends AnyRelations,
> extends SQLiteAsyncTransaction<"sync", SqliteWasmRunResult, TRelations> {
  static override readonly [entityKind]: string = "SqliteWasmTransaction";

  override transaction<T>(
    transaction: (
      tx: SqliteWasmTransaction<TRelations>,
    ) => T extends Promise<any>
      ? DrizzleTypeError<"Sync drivers can't use async functions in transactions!">
      : T,
  ): T {
    const savepoint = `sp${this.nestedIndex + 1}`;
    const tx = new SqliteWasmTransaction(
      "sync",
      this._.session.dialect,
      this._.session,
      this._.relations,
      this.nestedIndex + 1,
    );
    tx.run(sql.raw(`savepoint ${savepoint}`));
    try {
      const result = transaction(tx);
      tx.run(sql.raw(`release savepoint ${savepoint}`));
      return result as T;
    } catch (error) {
      runKeepingError(() =>
        tx.run(sql.raw(`rollback to savepoint ${savepoint}`)),
      );
      throw error;
    }
  }
}
