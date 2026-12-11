import type { relations } from "#drizzle/relations.ts";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";

type DrizzleZoteroDatabase = SQLiteAsyncDatabase<
  "sync",
  unknown,
  typeof relations
>;

/**
 * The client of the read engine: Drizzle with no transaction and no raw
 * handle, so that the engine runs on each driver (ADR 0086).
 */
export type ZoteroDatabase = Omit<
  DrizzleZoteroDatabase,
  "$client" | "transaction"
>;

/** The client of a writer, which also opens transactions. */
export type ZoteroWriteDatabase = DrizzleZoteroDatabase;
