import type { MemoryRowStore } from "#memory-row-store.ts";
import type { RowStore } from "#row-store.ts";
import { describe, expect, it } from "vitest";

import { ChunkStore } from "#chunk-store.ts";
import { memoryRowStore } from "#memory-row-store.ts";
import { StoredFile } from "#stored-file.ts";

const CHUNK = 16 * 1024;
const SETTINGS = { chunkSize: CHUNK, codec: "zstd", level: 1 } as const;

const pattern = (length: number, seed: number) =>
  Uint8Array.from({ length }, (_, at) => (at * 7 + seed) & 0xff);

function open(rows: RowStore, spillBytes = CHUNK * 64, chunkSize = CHUNK) {
  const facts = rows.readFile("file") ?? { size: 0 };
  return new StoredFile(
    "file",
    facts.size,
    new ChunkStore(
      rows,
      { ...SETTINGS, chunkSize },
      { cacheBytes: CHUNK * 8, spillBytes },
    ),
  );
}

function committed(rows: RowStore, bytes: Uint8Array) {
  const file = open(rows);
  file.write(bytes, 0);
  file.commit();
  return file;
}

const contents = (file: StoredFile) => {
  const bytes = new Uint8Array(file.size);
  file.read(bytes, 0);
  return bytes;
};

const chunkIndices = (rows: RowStore) =>
  rows.readChunks("file", 0, Number.MAX_SAFE_INTEGER).map(({ index }) => index);

describe("a stored file", () => {
  it("reads zeros past the end and counts only the bytes before it", () => {
    const rows = memoryRowStore();
    committed(rows, pattern(10_000, 1));
    const file = open(rows);
    const tail = new Uint8Array(8192).fill(0xee);
    expect(file.read(tail, 8192)).toBe(10_000 - 8192);
    expect(tail.subarray(0, 10_000 - 8192)).toEqual(
      pattern(10_000, 1).subarray(8192),
    );
    expect(tail.subarray(10_000 - 8192).every((byte) => byte === 0)).toBe(true);
    expect(file.read(new Uint8Array(100), 20_000)).toBe(0);
  });

  it("drops the chunks past a shrink and reads zeros where the file grows again", () => {
    const rows = memoryRowStore();
    const file = committed(rows, pattern(3 * CHUNK, 2));
    file.truncate(CHUNK + 1000);
    file.write(pattern(10, 3), 2 * CHUNK);
    file.commit();

    const expected = new Uint8Array(2 * CHUNK + 10);
    expected.set(pattern(3 * CHUNK, 2).subarray(0, CHUNK + 1000));
    expected.set(pattern(10, 3), 2 * CHUNK);
    expect(chunkIndices(rows)).toEqual([0, 1, 2]);
    expect(contents(open(rows))).toEqual(expected);
  });

  it("keeps the size of a shrink without rows for the chunks past it", () => {
    const rows = memoryRowStore();
    const file = committed(rows, pattern(3 * CHUNK, 4));
    file.truncate(CHUNK + 1000);
    file.commit();

    expect(chunkIndices(rows)).toEqual([0, 1]);
    const reopened = open(rows);
    expect(reopened.size).toBe(CHUNK + 1000);
    expect(contents(reopened)).toEqual(
      pattern(3 * CHUNK, 4).subarray(0, CHUNK + 1000),
    );
  });

  it("grows over a gap with no rows for the chunks of the gap", () => {
    const rows = memoryRowStore();
    const file = committed(rows, pattern(1000, 5));
    file.write(pattern(100, 6), 6 * CHUNK + 50);
    file.commit();

    expect(chunkIndices(rows)).toEqual([0, 6]);
    const reopened = open(rows);
    expect(reopened.size).toBe(6 * CHUNK + 150);
    const expected = new Uint8Array(6 * CHUNK + 150);
    expected.set(pattern(1000, 5));
    expected.set(pattern(100, 6), 6 * CHUNK + 50);
    expect(contents(reopened)).toEqual(expected);
  });

  it("writes only the chunk that a commit changes in part, with its other bytes kept", () => {
    const rows = memoryRowStore();
    committed(rows, pattern(3 * CHUNK, 7));
    const file = open(rows);
    const before = rows.rows.written;
    file.write(pattern(100, 8), CHUNK + 5000);
    file.commit();

    expect(rows.rows.written - before).toBe(1);
    const expected = pattern(3 * CHUNK, 7);
    expected.set(pattern(100, 8), CHUNK + 5000);
    expect(contents(open(rows))).toEqual(expected);
  });

  it("keeps each earlier write of a transaction and changes no byte when the row store refuses a staged write", () => {
    const rows = memoryRowStore();
    committed(rows, pattern(4 * CHUNK, 12));
    let refuse = false;
    const file = new StoredFile(
      "file",
      4 * CHUNK,
      new ChunkStore(
        {
          ...rows,
          writeStaged: (name, staged) => {
            if (refuse) throw new Error("the staged write fails");
            rows.writeStaged(name, staged);
          },
        },
        SETTINGS,
        { cacheBytes: CHUNK * 8, spillBytes: 2 * CHUNK },
      ),
    );
    const earlier = pattern(2 * CHUNK, 13);
    file.write(earlier, 0);
    refuse = true;
    expect(() => file.write(pattern(4096, 14), 3 * CHUNK)).toThrow(
      "the staged write fails",
    );

    const expected = pattern(4 * CHUNK, 12);
    expected.set(earlier);
    expect(contents(file)).toEqual(expected);
    refuse = false;
    file.commit();
    expect(contents(open(rows))).toEqual(expected);
  });

  it("reads its own staged pages when a file of the same name left staged pages in the same chunk store", () => {
    const rows = memoryRowStore();
    const chunks = new ChunkStore(rows, SETTINGS, {
      cacheBytes: CHUNK * 8,
      spillBytes: 2 * CHUNK,
    });
    const left = new StoredFile("file", 0, chunks);
    left.write(pattern(4 * CHUNK, 17), 0);
    expect(contents(left)).toEqual(pattern(4 * CHUNK, 17));
    const again = new StoredFile("file", 0, chunks);
    again.write(pattern(4 * CHUNK, 18), 0);

    expect(contents(again)).toEqual(pattern(4 * CHUNK, 18));
    again.commit();
    expect(contents(open(rows))).toEqual(pattern(4 * CHUNK, 18));
  });

  it("deletes its staged segments at a commit after it grows past the spill limit and shrinks back", () => {
    const rows: MemoryRowStore = memoryRowStore();
    committed(rows, pattern(CHUNK, 15));
    const file = open(rows, 2 * CHUNK);
    for (let chunk = 1; chunk <= 8; chunk++)
      file.write(pattern(CHUNK, 16 + chunk), chunk * CHUNK);
    expect(rows.stagedRows()).toBeGreaterThan(0);
    file.truncate(CHUNK);
    file.commit();

    expect(rows.stagedRows()).toBe(0);
    expect(contents(open(rows))).toEqual(pattern(CHUNK, 15));
  });

  it("reads each other staged page of a chunk after a write gives one of its pages back the bytes of the last commit", () => {
    const rows = memoryRowStore();
    const byPage = (from: number) =>
      Uint8Array.from({ length: 4 * CHUNK }, (_, at) => from + at / 4096);
    committed(rows, byPage(1));
    const file = open(rows, 2 * CHUNK);
    const changed = byPage(100);
    for (let chunk = 0; chunk < 4; chunk++)
      file.write(
        changed.subarray(chunk * CHUNK, (chunk + 1) * CHUNK),
        chunk * CHUNK,
      );
    expect(rows.stagedRows()).toBeGreaterThan(0);
    const last = new Uint8Array(4096);
    file.readCommitted(last, 4096);
    file.write(last, 4096);

    const expected = changed.slice();
    expected.set(byPage(1).subarray(4096, 8192), 4096);
    expect(contents(file)).toEqual(expected);
    file.endTransaction();
    expect(contents(open(rows))).toEqual(expected);
    expect(rows.stagedRows()).toBe(0);
  });

  it.each(Array.from({ length: 32 }, (_, at) => at + 1))(
    "reads its changes after the preparation of a commit and after the commit, with chunks of %i pages",
    (perChunk) => {
      const rows = memoryRowStore();
      const reopen = () => open(rows, CHUNK * 128, perChunk * 4096);
      const byPage = (from: number) =>
        Uint8Array.from({ length: 300 * 4096 }, (_, at) => from + at / 4096);
      const pagesOf = (file: StoredFile) =>
        contents(file).filter((_, at) => at % 4096 === 0);
      const changed = Uint8Array.from({ length: 300 }, (_, page) => 100 + page);
      const file = reopen();
      file.write(byPage(1), 0);
      file.commit();
      file.write(byPage(100), 0);
      while (file.prepareCommit());

      expect(pagesOf(file)).toEqual(changed);
      file.commit();
      expect(pagesOf(reopen())).toEqual(changed);
    },
  );

  it("keeps the row store unchanged until the commit", () => {
    const rows = memoryRowStore();
    committed(rows, pattern(2 * CHUNK, 9));
    const file = open(rows);
    file.write(pattern(4096, 10), 4096);
    file.truncate(CHUNK);

    expect(contents(open(rows))).toEqual(pattern(2 * CHUNK, 9));
  });
});
