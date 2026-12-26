import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { durableObjectRowStore } from "#durable-object.ts";

const FILE = "texts.sqlite";
const LIBRARY = "library.sqlite";
const CHUNK_BYTES = 16 * 1024;
const CHUNKS = 300;
const LAST_FIRST = Array.from({ length: CHUNKS }, (_, at) => CHUNKS - 1 - at);
const WORDS = "words of a PDF ";

const text = (bytes: number) => new Uint8Array(Buffer.alloc(bytes, WORDS));

it.for(["none", "full", "incremental"])(
  "leaves no byte of a deleted file with auto_vacuum = %s",
  (autoVacuum) => {
    using disk = mkdtempDisposableSync(join(tmpdir(), "wiped-file-"));
    const path = join(disk.path, "object.sqlite");
    using database = new DatabaseSync(path);
    database.exec(
      `pragma auto_vacuum = ${autoVacuum}; pragma secure_delete = off`,
    );
    const rows = durableObjectRowStore(
      {
        sql: {
          exec: (query, ...bindings) => ({
            toArray: () => database.prepare(query).all(...bindings),
            rowsRead: 0,
            rowsWritten: 0,
          }),
        },
        transactionSync: (body) => {
          database.exec("begin; savepoint body");
          const result = body();
          database.exec("release body; commit");
          return result;
        },
      },
      { wipedFile: FILE },
    );
    const timesOnDisk = () =>
      readFileSync(path, "latin1").split(WORDS).length - 1;
    const writeLibrary = (bytes: number) =>
      rows.transaction(() => {
        for (let index = 0; index < 100; index++)
          rows.writeChunk(LIBRARY, { index, data: new Uint8Array(bytes) });
      });

    rows.writeSettings({ chunkSize: CHUNK_BYTES, codec: "none", level: 0 });
    for (const indexes of [LAST_FIRST, LAST_FIRST.toReversed()]) {
      writeLibrary(9000);
      for (const bytes of [CHUNK_BYTES, 5000, 12_000])
        rows.transaction(() => {
          for (const index of indexes)
            rows.writeChunk(FILE, { index, data: text(bytes) });
        });
      rows.transaction(() => {
        for (const [segment, bytes] of [40_000, 90_000, 45_000].entries())
          rows.writeStaged(FILE, { segment, data: text(bytes) });
      });
      writeLibrary(3000);
      expect(timesOnDisk()).toBeGreaterThan(CHUNKS);

      rows.transaction(() => rows.deleteStaged(FILE));
      writeLibrary(7000);
      rows.transaction(() => rows.deleteChunks(FILE, CHUNKS / 2));
      rows.transaction(() => rows.deleteFile(FILE));
      expect(timesOnDisk()).toBe(0);
    }
  },
);
