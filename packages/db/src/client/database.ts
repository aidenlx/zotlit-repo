import type { SqliteDatabase } from "@zotlit/sqlite";

export type ZoteroDatabase = Omit<SqliteDatabase, "transaction">;

/** The client of a writer, which also opens transactions. */
export type ZoteroWriteDatabase = SqliteDatabase;
