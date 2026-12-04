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
  const isIterator = (value: unknown): value is Iterator<unknown> =>
    typeof value === "object" &&
    value !== null &&
    "next" in value &&
    typeof value.next === "function";
  const watchIterator = <T>(iterator: Iterator<T>): Iterator<T> =>
    new Proxy(iterator, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (key !== "next" || typeof value !== "function") return value;
        return (...args: []) =>
          guard<unknown>(() => Reflect.apply(value, target, args));
      },
    });
  const watchStatement = (statement: StatementSync): StatementSync =>
    new Proxy(statement, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key === "iterate")
          return (...args: unknown[]) => {
            const iterator = guard<unknown>(() =>
              Reflect.apply(value, target, args),
            );
            return isIterator(iterator) ? watchIterator(iterator) : iterator;
          };
        return (...args: unknown[]) =>
          guard<unknown>(() => Reflect.apply(value, target, args));
      },
    });
  return new Proxy(sqlite, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key === "prepare")
        return (...args: unknown[]) => {
          const statement = guard<unknown>(() =>
            Reflect.apply(value, target, args),
          );
          return typeof statement === "object" && statement !== null
            ? watchStatement(statement as StatementSync)
            : statement;
        };
      return (...args: unknown[]) =>
        guard<unknown>(() => Reflect.apply(value, target, args));
    },
  });
}
