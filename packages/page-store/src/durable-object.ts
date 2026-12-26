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
  "create table if not exists page_store_numbered_files (number integer primary key, file text not null, size integer not null)",
  "create table if not exists page_store_numbered_chunks (id integer primary key, data blob not null)",
  "create table if not exists page_store_segments (segment integer primary key, file text not null, data blob not null)",
  "create table if not exists page_store_moves (segment integer primary key, file text not null, places text not null)",
];

const CHUNKS_OF_A_FILE = 2 ** 32;

const WITH_NO_MOVE = "segment not in (select segment from page_store_moves)";

export const storageHasFile = (
  { sql }: DurableObjectSqlStorage,
  file: string,
): boolean =>
  sql
    .exec(
      "select 1 from sqlite_master where name = 'page_store_numbered_files'",
    )
    .toArray().length > 0 &&
  sql
    .exec("select 1 from page_store_numbered_files where file = ?", file)
    .toArray().length > 0;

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

  const numbers = new Map<string, number>();
  const numberOf = (file: string): number | undefined => {
    const known = numbers.get(file);
    if (known !== undefined) return known;
    const [row] = run(
      "select number from page_store_numbered_files where file = ?",
      file,
    );
    if (row) numbers.set(file, Number(row.number));
    return row && Number(row.number);
  };
  const addFile = (file: string, size: number): number => {
    const [row] = run(
      "insert into page_store_numbered_files (file, size) values (?, ?) returning number",
      file,
      size,
    );
    const number = Number(row!.number);
    numbers.set(file, number);
    return number;
  };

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
        "select size from page_store_numbered_files where file = ?",
        file,
      );
      return row ? { size: Number(row.size) } : undefined;
    },
    writeFile(file, { size }) {
      const number = numberOf(file);
      if (number === undefined) addFile(file, size);
      else
        run(
          "update page_store_numbered_files set size = ? where number = ?",
          size,
          number,
        );
    },
    deleteFile(file) {
      const number = numberOf(file);
      if (number === undefined) return;
      store.deleteChunks(file, 0);
      run("delete from page_store_numbered_files where number = ?", number);
      numbers.delete(file);
    },
    readChunks(file, from, to) {
      const number = numberOf(file);
      if (number === undefined) return [];
      const first = number * CHUNKS_OF_A_FILE;
      return run(
        "select id, data from page_store_numbered_chunks where id >= ? and id < ? order by id",
        first + from,
        first + to,
      ).map((row): StoredChunk => ({
        index: Number(row.id) - first,
        data: new Uint8Array(row.data as ArrayBuffer),
      }));
    },
    writeChunk(file, { index, data }) {
      const number = numberOf(file) ?? addFile(file, 0);
      run(
        "insert into page_store_numbered_chunks (id, data) values (?, ?) on conflict (id) do update set data = excluded.data",
        number * CHUNKS_OF_A_FILE + index,
        data,
      );
    },
    deleteChunks(file, from) {
      const number = numberOf(file);
      if (number === undefined) return;
      const first = number * CHUNKS_OF_A_FILE;
      run(
        "delete from page_store_numbered_chunks where id >= ? and id < ?",
        first + from,
        first + CHUNKS_OF_A_FILE,
      );
    },
    readStaged(file, segment, range) {
      const [row] = range
        ? run(
            "select substr(data, ?, ?) as data from page_store_segments where segment = ? and file = ?",
            range.start + 1,
            range.length,
            segment,
            file,
          )
        : run(
            "select data from page_store_segments where segment = ? and file = ?",
            segment,
            file,
          );
      return row ? new Uint8Array(row.data as ArrayBuffer) : undefined;
    },
    writeStaged(file, { segment, data }) {
      run(
        "insert into page_store_segments (segment, file, data) values (?, ?, ?)",
        segment,
        file,
        data,
      );
    },
    deleteStaged(file) {
      const deleted = `delete from page_store_segments where ${WITH_NO_MOVE}`;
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
        "insert into page_store_moves (segment, file, places) values (?, ?, ?)",
        segment,
        file,
        JSON.stringify(places),
      );
    },
    deleteSegment(file, segment) {
      run(
        "delete from page_store_segments where segment = ? and file = ?",
        segment,
        file,
      );
      run(
        "delete from page_store_moves where segment = ? and file = ?",
        segment,
        file,
      );
    },
    wipes: () => false,
    transaction(body) {
      try {
        return storage.transactionSync(body);
      } catch (error) {
        numbers.clear();
        throw error;
      }
    },
  };
  return wipedFile === undefined ? store : withWipedFile(store, run, wipedFile);
}
