import type { ChangeEvent } from "#contract/rpc.ts";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { isCorruption } from "./node-client.ts";

export type FileReplaced = Extract<
  ChangeEvent,
  { readonly _tag: "search-file-replaced" }
>;

export function isMainFileDamaged(
  sqlite: DatabaseSync,
  failure: unknown,
): boolean {
  let error = failure;
  while (error instanceof Error && error.cause instanceof Error)
    error = error.cause;
  if (!isCorruption(error)) return false;
  try {
    const found = sqlite.prepare("pragma main.quick_check(1)").get();
    return found?.["quick_check"] !== "ok";
  } catch (cause) {
    return isCorruption(cause);
  }
}

function readSchema(sqlite: DatabaseSync): void {
  sqlite.exec("select 1 from sqlite_schema");
}

export function deleteDatabase(path: string): void {
  for (const suffix of ["", "-wal", "-shm"])
    rmSync(path + suffix, { force: true });
}

export function openReplaceable<A>(
  path: string,
  use: (sqlite: DatabaseSync) => A,
  onReplaced: () => void,
): A {
  mkdirSync(dirname(path), { recursive: true });
  let damaged = false;
  const open = () => {
    const sqlite = new DatabaseSync(path, {
      allowExtension: true,
      readBigInts: true,
    });
    try {
      readSchema(sqlite);
      return use(sqlite);
    } catch (cause) {
      damaged = isMainFileDamaged(sqlite, cause);
      sqlite.close();
      throw cause;
    }
  };
  try {
    return open();
  } catch (cause) {
    if (!damaged) throw cause;
    deleteDatabase(path);
    onReplaced();
    return open();
  }
}
