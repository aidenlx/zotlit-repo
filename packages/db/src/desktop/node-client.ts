import type { Logger, Query } from "drizzle-orm";
import { DefaultLogger, DrizzleQueryError, NoopLogger } from "drizzle-orm";
import type { NodeSQLiteRunResult } from "drizzle-orm/node-sqlite";
import {
  NodeSQLiteDatabase,
  NodeSQLiteSession,
  nodeSQLiteCodecs,
} from "drizzle-orm/node-sqlite";
import type {
  SQLiteAsyncPreparedQueryConfig,
  SQLiteExecuteMethod,
  SQLiteQueryExecutors,
} from "drizzle-orm/sqlite-core";
import {
  SQLiteAsyncPreparedQuery,
  SQLiteDialect,
} from "drizzle-orm/sqlite-core";
import type { DatabaseSyncOptions, StatementSync } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";

import { relations } from "#drizzle/relations.ts";

export interface DatabaseOptions {
  connection?: DatabaseSyncOptions;
  jit?: boolean;
  logger?: boolean | Logger;
}

export type NodeDatabaseClient = NodeSQLiteDatabase<typeof relations> & {
  $client: DatabaseSync;
};

export interface NodeConnection {
  client(): NodeDatabaseClient;
}

function safeInteger(value: number | bigint): number | bigint {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}

type PreparedQueryConfig = Omit<
  SQLiteAsyncPreparedQueryConfig,
  "statement" | "run"
>;

class StatementSetSession extends NodeSQLiteSession<typeof relations> {
  readonly #sqlite: DatabaseSync;
  readonly #logger: Logger;
  readonly #statements = new Map<string, StatementSync>();

  constructor(
    sqlite: DatabaseSync,
    dialect: SQLiteDialect,
    logger: Logger | undefined,
  ) {
    super(sqlite, dialect, relations, { logger });
    this.#sqlite = sqlite;
    this.#logger = logger ?? new NoopLogger();
  }

  #statement(query: Query): StatementSync {
    const held = this.#statements.get(query.sql);
    if (held) return held;
    try {
      const statement = this.#sqlite.prepare(query.sql);
      this.#statements.set(query.sql, statement);
      return statement;
    } catch (cause) {
      throw new DrizzleQueryError(query.sql, undefined, cause as Error);
    }
  }

  // oxlint-disable-next-line max-params -- Drizzle's own session signature
  override prepareQuery<T extends Omit<PreparedQueryConfig, "run">>(
    query: Query,
    mode: "arrays" | "objects" | "raw",
    _prepare: boolean,
    executeMethod?: SQLiteExecuteMethod,
    mapper?: (rows: unknown[]) => unknown,
  ): SQLiteAsyncPreparedQuery<T & { run: NodeSQLiteRunResult }> {
    const statement = this.#statement(query);
    const ready = (arrays: boolean) => {
      statement.setReadBigInts(mapper !== undefined);
      statement.setReturnArrays(arrays);
      return statement;
    };
    const executors: SQLiteQueryExecutors<"sync"> = {
      all: (params) => {
        const rows = ready(mode === "arrays").all(...(params as never[]));
        return mode === "objects" ? rows.map((row) => ({ ...row })) : rows;
      },
      get: (params) => {
        const row = ready(mode === "arrays").get(...(params as never[]));
        return row && mode === "objects" ? { ...row } : row;
      },
      run: (params) => {
        statement.setReadBigInts(true);
        const { changes, lastInsertRowid } = statement.run(
          ...(params as never[]),
        );
        return {
          changes: safeInteger(changes),
          lastInsertRowid: safeInteger(lastInsertRowid),
        };
      },
    };
    return new SQLiteAsyncPreparedQuery(
      "sync",
      executeMethod,
      executors,
      query,
      mapper,
      mode,
      this.#logger,
      undefined,
    );
  }
}

function logger(option: boolean | Logger | undefined): Logger | undefined {
  if (option === true) return new DefaultLogger();
  if (option === false) return undefined;
  return option;
}

export function createClient(url: string, options?: DatabaseOptions) {
  return connectClient(
    new DatabaseSync(url, options?.connection ?? {}),
    options,
  );
}

export function nodeConnection(
  sqlite: DatabaseSync,
  options?: Omit<DatabaseOptions, "connection">,
): NodeConnection {
  const dialect = new SQLiteDialect({
    codecs: nodeSQLiteCodecs,
    useJitMappers: options?.jit === true,
  });
  const session = new StatementSetSession(
    sqlite,
    dialect,
    logger(options?.logger),
  );
  return {
    client: () =>
      Object.assign(
        new NodeSQLiteDatabase("sync", dialect, session, relations),
        { $client: sqlite },
      ),
  };
}

export function connectClient(
  sqlite: DatabaseSync,
  options?: Omit<DatabaseOptions, "connection">,
) {
  return nodeConnection(sqlite, options).client();
}
