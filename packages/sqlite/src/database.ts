import type { SqlValue } from "./sql.ts";
import { Sql } from "./sql.ts";

export interface RunResult {
  readonly changes: number | bigint;
  readonly lastInsertRowid: number | bigint;
}

/** An integer outside the safe range is read as a bigint. */
export interface SqliteDriver {
  all(text: string, values: readonly SqlValue[]): Record<string, unknown>[];
  get(
    text: string,
    values: readonly SqlValue[],
  ): Record<string, unknown> | undefined;
  run(text: string, values: readonly SqlValue[]): RunResult;
}

export class QueryError extends Error {
  override readonly name = "QueryError";
  readonly text: string;
  readonly values: readonly SqlValue[];

  constructor(statement: Sql, cause: unknown) {
    super(`Failed query: ${statement.text}`, { cause });
    this.text = statement.text;
    this.values = statement.values;
  }
}

export function safeInteger(value: number | bigint): number | bigint {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}

export type Statement<Row = unknown> = Sql<Row> | string;

export type StatementObserver = (statement: Sql) => void;

export type SqliteReader = Pick<SqliteDatabase, "all" | "get" | "run">;

export class SqliteDatabase {
  readonly #driver: SqliteDriver;
  readonly #observe: StatementObserver | undefined;
  #depth = 0;

  constructor(driver: SqliteDriver, observe?: StatementObserver) {
    this.#driver = driver;
    this.#observe = observe;
  }

  all<Row>(statement: Statement<Row>): Row[] {
    return this.#run(statement, "all") as Row[];
  }

  get<Row>(statement: Statement<Row>): Row | undefined {
    return this.#run(statement, "get") as Row | undefined;
  }

  run(statement: Statement): RunResult {
    return this.#run(statement, "run") as RunResult;
  }

  /**
   * Rolls back when `body` throws. A transaction inside another one is a savepoint of it.
   * An `immediate` one takes the write lock before its first statement.
   */
  transaction<T>(
    body: (tx: this) => T,
    { immediate = false }: { readonly immediate?: boolean } = {},
  ): T {
    const savepoint = this.#depth === 0 ? null : `sp${this.#depth}`;
    const begin = immediate ? "begin immediate" : "begin";
    this.run(savepoint ? `savepoint ${savepoint}` : begin);
    this.#depth++;
    try {
      const result = body(this);
      this.run(savepoint ? `release savepoint ${savepoint}` : "commit");
      return result;
    } catch (error) {
      try {
        this.run(savepoint ? `rollback to savepoint ${savepoint}` : "rollback");
      } catch {
        // SQLite ended the transaction on its own; the first error tells why.
      }
      throw error;
    } finally {
      this.#depth--;
    }
  }

  #run(given: Statement, method: keyof SqliteDriver): unknown {
    const statement = typeof given === "string" ? new Sql(given) : given;
    this.#observe?.(statement);
    try {
      return this.#driver[method](statement.text, statement.values);
    } catch (cause) {
      throw new QueryError(statement, cause);
    }
  }
}
