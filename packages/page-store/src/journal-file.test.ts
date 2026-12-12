import { describe, expect, it } from "vitest";

import { ChunkStore, PAGE } from "#chunk-store.ts";
import { JournalFile } from "#journal-file.ts";
import { memoryRowStore } from "#memory-row-store.ts";
import { StoredFile } from "#stored-file.ts";

describe("a journal file", () => {
  it("reads the page number of a record after the row store refuses the spill of the page that follows it", () => {
    const rows = memoryRowStore();
    let refuse = false;
    const chunks = new ChunkStore(
      {
        ...rows,
        writeStaged: (file, staged) => {
          if (refuse) throw new Error("the test refuses the staged write");
          rows.writeStaged(file, staged);
        },
      },
      { chunkSize: PAGE, codec: "zstd", level: 1 },
      { cacheBytes: 0, spillBytes: PAGE },
    );
    const journal = new JournalFile(
      new StoredFile("/library.sqlite", 0, chunks),
      new StoredFile("/library.sqlite-journal-spill", 0, chunks),
      { main: true },
    );
    journal.write(new Uint8Array(PAGE).fill(3), 0);
    journal.write(Uint8Array.of(0, 0, 0, 1), PAGE);
    refuse = true;
    expect(() => journal.write(new Uint8Array(PAGE).fill(7), PAGE + 4)).toThrow(
      "the test refuses the staged write",
    );

    const word = new Uint8Array(4);
    journal.read(word, PAGE);
    expect(word).toEqual(Uint8Array.of(0, 0, 0, 1));
  });

  it("keeps each byte of the journal when the row store refuses a truncate", () => {
    const rows = memoryRowStore();
    let refuse = false;
    const chunks = new ChunkStore(
      {
        ...rows,
        writeStaged: (file, staged) => {
          if (refuse) throw new Error("the test refuses the staged write");
          rows.writeStaged(file, staged);
        },
      },
      { chunkSize: PAGE, codec: "zstd", level: 1 },
      { cacheBytes: 0, spillBytes: PAGE },
    );
    const db = new StoredFile("/library.sqlite", 0, chunks);
    db.write(new Uint8Array(PAGE).fill(1), 0);
    db.write(new Uint8Array(PAGE).fill(2), PAGE);
    db.endTransaction();
    const journal = new JournalFile(
      db,
      new StoredFile("/library.sqlite-journal-spill", 0, chunks),
      { main: true },
    );
    journal.write(new Uint8Array(28).fill(9), 0);
    for (const [page, at] of [
      [1, 512],
      [2, 520 + PAGE],
    ] as const) {
      journal.write(Uint8Array.of(0, 0, 0, page), at);
      journal.write(new Uint8Array(PAGE).fill(page), at + 4);
      journal.write(Uint8Array.of(0, 0, 0, 5), at + 4 + PAGE);
    }
    const before = new Uint8Array(journal.size);
    journal.read(before, 0);

    refuse = true;
    expect(() => journal.truncate(600)).toThrow(
      "the test refuses the staged write",
    );
    refuse = false;

    const after = new Uint8Array(journal.size);
    journal.read(after, 0);
    expect(after).toEqual(before);
  });
});
