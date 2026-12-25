import type { ChangeEvent } from "#contract/rpc.ts";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { isCorruption } from "./node-client.ts";

export type FileReplaced = Extract<
  ChangeEvent,
  { readonly _tag: "search-file-replaced" }
>;

/** Tells whether `failure` comes from damage in the main file of `sqlite`, and not in an attached one. */
export function isDamaged(sqlite: DatabaseSync, failure: unknown): boolean {
  let error = failure;
  while (error instanceof Error && error.cause instanceof Error)
    error = error.cause;
  if (!isCorruption(error)) return false;
  try {
    const found = sqlite.prepare("pragma main.quick_check(1)").get();
    return found?.["quick_check"] !== "ok";
  } catch (error) {
    return isCorruption(error);
  }
}

export function deleteDatabase(path: string): void {
  for (const suffix of ["", "-wal", "-shm"])
    rmSync(path + suffix, { force: true });
}

/** Opens a file that ZotLit can make again. A damaged one is deleted, and `use` gets a new file. */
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
      // The tokenizer loads first in `use`, and its failure hides that of a damaged file.
      sqlite.exec("select 1 from sqlite_schema");
      return use(sqlite);
    } catch (cause) {
      damaged = isDamaged(sqlite, cause);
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
