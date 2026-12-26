import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { durableObjectRowStore } from "#durable-object.ts";

const FILE = "texts.sqlite";
const CHUNK_BYTES = 16 * 1024;
const CHUNKS = 300;
const WORDS = "words of a PDF ";

it("leaves no byte of a deleted file whose chunks came with the last one first", () => {
  using disk = mkdtempDisposableSync(join(tmpdir(), "wiped-file-"));
  const path = join(disk.path, "object.sqlite");
  using database = new DatabaseSync(path);
  database.exec("pragma secure_delete = off");
  const rows = durableObjectRowStore(
    {
      sql: {
        exec: (query, ...bindings) => ({
          toArray: () => database.prepare(query).all(...bindings),
          rowsRead: 0,
          rowsWritten: 0,
        }),
      },
      transactionSync: (body) => body(),
    },
    { wipedFile: FILE },
  );
  rows.writeSettings({ chunkSize: CHUNK_BYTES, codec: "none", level: 0 });
  const data = new Uint8Array(Buffer.alloc(CHUNK_BYTES, WORDS));
  for (let index = CHUNKS - 1; index >= 0; index--)
    rows.writeChunk(FILE, { index, data });
  expect(readFileSync(path).includes(WORDS)).toBe(true);

  rows.deleteFile(FILE);
  expect(readFileSync(path).includes(WORDS)).toBe(false);
});
