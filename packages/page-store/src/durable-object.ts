import type { ChunkPlace, RowStore, StoredChunk } from "./row-store.ts";
import { withWipedFile } from "./wiped-file.ts";

interface SqlCursor {
  toArray(): Record<string, unknown>[];
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

/** The part of the storage of a SQLite-backed Durable Object (`ctx.storage`) that the row store uses. */
export interface DurableObjectSqlStorage {
  readonly sql: {
    exec(
      query: string,
      ...bindings: (string | number | Uint8Array)[]
    ): SqlCursor;
  };
  transactionSync<T>(body: () => T): T;
}

const TABLES = [
  "create table if not exists page_store_settings (id integer primary key check (id = 1), chunk_size integer not null, codec text not null, level integer not null)",
  "create table if not exists page_store_files (file text primary key, size integer not null) without rowid",
  "create table if not exists page_store_chunks (file text not null, chunk integer not null, data blob not null, primary key (file, chunk)) without rowid",
  "create table if not exists page_store_staged (file text not null, segment integer not null, data blob not null, primary key (file, segment)) without rowid",
  "create table if not exists page_store_moves (file text not null, segment integer not null, places text not null, primary key (file, segment)) without rowid",
];

const WITH_NO_MOVE =
  "not exists (select 1 from page_store_moves as m where m.file = page_store_staged.file and m.segment = page_store_staged.segment)";

export const storageHasFile = (
  { sql }: DurableObjectSqlStorage,
  file: string,
): boolean =>
  sql
    .exec("select 1 from sqlite_master where name = 'page_store_files'")
    .toArray().length > 0 &&
  sql.exec("select 1 from page_store_files where file = ?", file).toArray()
    .length > 0;

export function durableObjectRowStore(
  storage: DurableObjectSqlStorage,
  { wipedFile }: { readonly wipedFile?: string } = {},
): RowStore {
  const rows = { read: 0, written: 0 };
  const run = (
    query: string,
    ...bindings: (string | number | Uint8Array)[]
  ) => {
    const cursor = storage.sql.exec(query, ...bindings);
    const result = cursor.toArray();
    rows.read += cursor.rowsRead;
    rows.written += cursor.rowsWritten;
    return result;
  };
  for (const table of TABLES) run(table);

  const store: RowStore = {
    rows,
    readSettings() {
      const [row] = run(
        "select chunk_size, codec, level from page_store_settings",
      );
      return row
        ? {
            chunkSize: Number(row.chunk_size),
            codec: String(row.codec),
            level: Number(row.level),
          }
        : undefined;
    },
    writeSettings({ chunkSize, codec, level }) {
      run(
        "insert into page_store_settings (id, chunk_size, codec, level) values (1, ?, ?, ?) on conflict (id) do update set chunk_size = excluded.chunk_size, codec = excluded.codec, level = excluded.level",
        chunkSize,
        codec,
        level,
      );
    },
    readFile(file) {
      const [row] = run(
        "select size from page_store_files where file = ?",
        file,
      );
      return row ? { size: Number(row.size) } : undefined;
    },
    writeFile(file, { size }) {
      run(
        "insert into page_store_files (file, size) values (?, ?) on conflict (file) do update set size = excluded.size",
        file,
        size,
      );
    },
    deleteFile(file) {
      run("delete from page_store_chunks where file = ?", file);
      run("delete from page_store_files where file = ?", file);
    },
    readChunks(file, from, to) {
      return run(
        "select chunk, data from page_store_chunks where file = ? and chunk >= ? and chunk < ? order by chunk",
        file,
        from,
        to,
      ).map((row): StoredChunk => ({
        index: Number(row.chunk),
        data: new Uint8Array(row.data as ArrayBuffer),
      }));
    },
    writeChunk(file, { index, data }) {
      run(
        "insert into page_store_chunks (file, chunk, data) values (?, ?, ?) on conflict (file, chunk) do update set data = excluded.data",
        file,
        index,
        data,
      );
    },
    deleteChunks(file, from) {
      run(
        "delete from page_store_chunks where file = ? and chunk >= ?",
        file,
        from,
      );
    },
    readStaged(file, segment, range) {
      const [row] = range
        ? run(
            "select substr(data, ?, ?) as data from page_store_staged where file = ? and segment = ?",
            range.start + 1,
            range.length,
            file,
            segment,
          )
        : run(
            "select data from page_store_staged where file = ? and segment = ?",
            file,
            segment,
          );
      return row ? new Uint8Array(row.data as ArrayBuffer) : undefined;
    },
    writeStaged(file, { segment, data }) {
      run(
        "insert into page_store_staged (file, segment, data) values (?, ?, ?) on conflict (file, segment) do update set data = excluded.data",
        file,
        segment,
        data,
      );
    },
    deleteStaged(file) {
      const deleted = `delete from page_store_staged where ${WITH_NO_MOVE}`;
      if (file === undefined) run(deleted);
      else run(`${deleted} and file = ?`, file);
    },
    readMoves() {
      return run(
        "select file, segment, places from page_store_moves order by segment",
      ).map((row) => ({
        file: String(row.file),
        segment: Number(row.segment),
        places: JSON.parse(String(row.places)) as ChunkPlace[],
      }));
    },
    writeMove(file, { segment, places }) {
      run(
        "insert into page_store_moves (file, segment, places) values (?, ?, ?)",
        file,
        segment,
        JSON.stringify(places),
      );
    },
    deleteSegment(file, segment) {
      run(
        "delete from page_store_staged where file = ? and segment = ?",
        file,
        segment,
      );
      run(
        "delete from page_store_moves where file = ? and segment = ?",
        file,
        segment,
      );
    },
    wipes: () => false,
    transaction: (body) => storage.transactionSync(body),
  };
  return wipedFile === undefined ? store : withWipedFile(store, run, wipedFile);
}
