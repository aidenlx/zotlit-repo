import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { describeDriverConformance } from "@zotlit/sqlite/__fixtures__/conformance";
import type { ConformanceConnection } from "@zotlit/sqlite/__fixtures__/conformance";

import { createClient } from "./__fixtures__/client.ts";
import { connectClient } from "./node-client.ts";

const root = mkdtempDisposableSync(join(tmpdir(), "zotlit-conformance-"));
afterAll(() => root.remove());

let files = 0;

function databaseFile(setup: string): string {
  const path = join(root.path, `zotero-${++files}.sqlite`);
  const sqlite = new DatabaseSync(path);
  sqlite.exec(setup);
  sqlite.close();
  return path;
}

function connection(
  db: ReturnType<typeof connectClient>,
): ConformanceConnection {
  return { db, [Symbol.dispose]: () => db.sqlite.close() };
}

describeDriverConformance("node:sqlite", {
  open: (setup) => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(setup);
    return connection(connectClient(sqlite));
  },
  openReadOnly: (setup) =>
    connection(createClient(databaseFile(setup), { readOnly: true })),
  openShared: (setup) => {
    const path = databaseFile(setup);
    return [connection(createClient(path)), connection(createClient(path))];
  },
});
