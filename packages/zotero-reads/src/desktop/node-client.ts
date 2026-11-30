import type { OpenClient } from "#worker/connection.ts";
import { Effect } from "effect";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import type { NodeDatabaseClient } from "@zotlit/db/client/node";

const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

export function nodeClient(client: NodeDatabaseClient): OpenClient {
  return { client, close: Effect.sync(() => client.$client.close()) };
}

export function closeClient(client: NodeDatabaseClient): Effect.Effect<void> {
  return Effect.sync(() => client.$client.close()).pipe(
    Effect.catchDefect(() => Effect.void),
  );
}

export function isCorruption(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("errcode" in error))
    return false;
  const { errcode } = error;
  if (typeof errcode !== "number") return false;
  const primary = errcode & 0xff;
  return primary === SQLITE_CORRUPT || primary === SQLITE_NOTADB;
}

export function watchCorruption(
  sqlite: DatabaseSync,
  onCorruption: () => void,
): DatabaseSync {
  const guard = <A>(run: () => A): A => {
    try {
      return run();
    } catch (error) {
      if (isCorruption(error)) onCorruption();
      throw error;
    }
  };
  const watchIterator = <T>(iterator: Iterator<T>): Iterator<T> =>
    new Proxy(iterator, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "next" || typeof value !== "function") return value;
        return (...args: []) => guard(() => value.apply(target, args));
      },
    });
  const watchStatement = (statement: StatementSync): StatementSync =>
    new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key === "iterate")
          return (...args: unknown[]) =>
            watchIterator(guard(() => value.apply(target, args)));
        return (...args: unknown[]) => guard(() => value.apply(target, args));
      },
    });
  return new Proxy(sqlite, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key === "prepare")
        return (...args: unknown[]) =>
          watchStatement(guard(() => value.apply(target, args)));
      return (...args: unknown[]) => guard(() => value.apply(target, args));
    },
  });
}
