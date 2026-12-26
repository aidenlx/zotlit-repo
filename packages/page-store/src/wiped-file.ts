import type { RowStore, StoredChunk } from "./row-store.ts";

type Run = (
  query: string,
  ...bindings: (string | number | Uint8Array)[]
) => Record<string, unknown>[];

const CHUNKS = "page_store_wiped_chunks";
const STAGED = "page_store_wiped_staged";
const LENGTH_BYTES = 4;

/**
 * Gives `below` with `file` and its journals in tables of their own, where a
 * delete leaves none of their bytes in the storage. "A wiped file" in the
 * README of the package tells which rules of SQLite the two tables rely on.
 */
export function withWipedFile(
  below: RowStore,
  run: Run,
  file: string,
): RowStore {
  const isWiped = (name: string) => name.startsWith(file);
  const create = (table: string) => {
    run(
      `create table if not exists ${table} (id integer primary key, file text not null, data blob not null)`,
    );
    run(
      `insert or ignore into ${table} (id, file, data) values (-4, '', zeroblob(2000)), (-3, '', zeroblob(2000)), (-2, '', zeroblob(2000)), (-1, '', zeroblob(2000))`,
    );
  };
  create(CHUNKS);
  create(STAGED);

  let slotBytes: number | undefined;
  const slotOf = (data: Uint8Array) => {
    slotBytes ??= (below.readSettings()!.chunkSize * 33) / 32;
    const slot = new Uint8Array(slotBytes);
    new DataView(slot.buffer).setUint32(0, data.length);
    slot.set(data, LENGTH_BYTES);
    return slot;
  };
  const wipeChunks = (from: number) =>
    run(
      `update ${CHUNKS} set data = zeroblob(length(data)) where id >= ? and substr(data, 1, ${LENGTH_BYTES}) <> zeroblob(${LENGTH_BYTES})`,
      from,
    );

  return {
    ...below,
    wipes: isWiped,
    deleteFile(name) {
      if (name === file) {
        wipeChunks(0);
        run(`drop table ${CHUNKS}`);
        create(CHUNKS);
      }
      below.deleteFile(name);
    },
    readChunks(name, from, to) {
      if (name !== file) return below.readChunks(name, from, to);
      return run(
        `select id, data from ${CHUNKS} where id >= ? and id < ? order by id`,
        from,
        to,
      ).flatMap((row): StoredChunk[] => {
        const slot = row.data as ArrayBuffer;
        const length = new DataView(slot).getUint32(0);
        return length === 0
          ? []
          : [
              {
                index: Number(row.id),
                data: new Uint8Array(slot, LENGTH_BYTES, length),
              },
            ];
      });
    },
    writeChunk(name, { index, data }) {
      if (name !== file) return below.writeChunk(name, { index, data });
      const slot = slotOf(data);
      const [{ next }] = run(`select max(id) + 1 as next from ${CHUNKS}`) as [
        { next: number },
      ];
      for (let id = next; id <= index; id++)
        run(
          `insert into ${CHUNKS} (id, file, data) values (?, '', zeroblob(?))`,
          id,
          slot.length,
        );
      run(`update ${CHUNKS} set data = ? where id = ?`, slot, index);
    },
    deleteChunks(name, from) {
      if (name === file) wipeChunks(from);
      else below.deleteChunks(name, from);
    },
    readStaged(name, segment, range) {
      if (!isWiped(name)) return below.readStaged(name, segment, range);
      const [row] = run(
        `select substr(data, ?, ?) as data from ${STAGED} where id = ?`,
        (range?.start ?? 0) + 1,
        range?.length ?? Number.MAX_SAFE_INTEGER,
        segment,
      );
      return row ? new Uint8Array(row.data as ArrayBuffer) : undefined;
    },
    writeStaged(name, { segment, data }) {
      if (!isWiped(name)) return below.writeStaged(name, { segment, data });
      run(
        `insert into ${STAGED} (id, file, data) values (?, ?, ?)`,
        segment,
        name,
        data,
      );
    },
    deleteStaged(name) {
      if (name === undefined || !isWiped(name)) below.deleteStaged(name);
      if (name !== undefined && !isWiped(name)) return;
      const which = name === undefined ? "id >= 0" : "file = ?";
      const bindings = name === undefined ? [] : [name];
      run(
        `update ${STAGED} set data = zeroblob(length(data)) where ${which}`,
        ...bindings,
      );
      run(`delete from ${STAGED} where ${which}`, ...bindings);
    },
  };
}
