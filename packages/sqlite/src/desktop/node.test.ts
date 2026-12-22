import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { nodeDriver } from "./node.ts";

import { describeDriverConformance } from "#__fixtures__/conformance.ts";
import { SqliteDatabase } from "#database.ts";

// Windows cannot remove a folder while a file in it is open.
const root = mkdtempDisposableSync(join(tmpdir(), "zotlit-sqlite-"));
afterAll(() => root.remove());

let files = 0;

function databaseFile(): string {
  return join(root.path, `probe-${++files}.sqlite`);
}

function connect(sqlite: DatabaseSync) {
  return {
    db: new SqliteDatabase(nodeDriver(sqlite)),
    [Symbol.dispose]: () => sqlite.close(),
  };
}

describeDriverConformance("node:sqlite", {
  open: (setup) => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(setup);
    return connect(sqlite);
  },
  openReadOnly: (setup) => {
    const file = databaseFile();
    using writer = new DatabaseSync(file);
    writer.exec(setup);
    return connect(new DatabaseSync(file, { readOnly: true }));
  },
  openShared: (setup) => {
    const file = databaseFile();
    const writer = new DatabaseSync(file);
    writer.exec(setup);
    return [connect(writer), connect(new DatabaseSync(file))];
  },
});
