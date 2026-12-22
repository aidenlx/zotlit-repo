import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { nodeDriver } from "./node.ts";

import { describeDriverConformance } from "#__fixtures__/conformance.ts";
import { SqliteDatabase } from "#database.ts";

function connect(
  sqlite: DatabaseSync,
  directory?: Disposable & { remove(): void },
) {
  return {
    db: new SqliteDatabase(nodeDriver(sqlite)),
    [Symbol.dispose]: () => {
      sqlite.close();
      directory?.remove();
    },
  };
}

describeDriverConformance("node:sqlite", {
  open: (setup) => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(setup);
    return connect(sqlite);
  },
  openReadOnly: (setup) => {
    const directory = mkdtempDisposableSync(join(tmpdir(), "zotlit-sqlite-"));
    const file = join(directory.path, "probe.sqlite");
    using writer = new DatabaseSync(file);
    writer.exec(setup);
    return connect(new DatabaseSync(file, { readOnly: true }), directory);
  },
  openShared: (setup) => {
    const directory = mkdtempDisposableSync(join(tmpdir(), "zotlit-sqlite-"));
    const file = join(directory.path, "probe.sqlite");
    const writer = new DatabaseSync(file);
    writer.exec(setup);
    return [connect(writer), connect(new DatabaseSync(file), directory)];
  },
});
