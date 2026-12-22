import type { DatabaseSyncOptions } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";

import type { SqliteDriver, StatementObserver } from "@zotlit/sqlite";
import { SqliteDatabase } from "@zotlit/sqlite";
import { nodeDriver } from "@zotlit/sqlite/node";

export class NodeDatabaseClient extends SqliteDatabase {
  readonly sqlite: DatabaseSync;
  readonly #driver: SqliteDriver;
  readonly #observe: StatementObserver | undefined;

  constructor(
    sqlite: DatabaseSync,
    observe?: StatementObserver,
    driver = nodeDriver(sqlite),
  ) {
    super(driver, observe);
    this.sqlite = sqlite;
    this.#driver = driver;
    this.#observe = observe;
  }

  /** A new client over the same connection, for a caller that keeps facts of the file by its client. */
  renew(): NodeDatabaseClient {
    return new NodeDatabaseClient(this.sqlite, this.#observe, this.#driver);
  }
}

export function createClient(
  path: string,
  options: DatabaseSyncOptions = {},
): NodeDatabaseClient {
  return connectClient(new DatabaseSync(path, options));
}

export function connectClient(
  sqlite: DatabaseSync,
  observe?: StatementObserver,
): NodeDatabaseClient {
  return new NodeDatabaseClient(sqlite, observe);
}
