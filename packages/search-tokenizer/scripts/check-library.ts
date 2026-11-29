#!/usr/bin/env node
import { extname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { checkTokenizer, report } from "./smoke.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    update: { type: "boolean", default: false },
    arch: { type: "string" },
  },
});
const [library] = positionals;
if (library === undefined) {
  console.error(
    "Usage: node scripts/check-library.ts <library> [--arch <x64|arm64>] [--update]",
  );
  process.exit(2);
}

if (values.arch !== undefined && values.arch !== process.arch) {
  console.error(
    `Node runs as ${process.arch}, but the library is for ${values.arch}: run the check with the Node build for ${values.arch}`,
  );
  process.exit(1);
}

const path = resolve(library);
using db = new DatabaseSync(":memory:", { allowExtension: true });
const load: (path: string, entryPoint: string) => void =
  db.loadExtension.bind(db);
load(path.slice(0, path.length - extname(path).length), "sqlite3_zotlit_init");
db.enableLoadExtension(false);
const failures = checkTokenizer(
  {
    exec: (sql) => db.exec(sql),
    rows: (sql, params) => db.prepare(sql).all(...params),
  },
  values.update,
);
report(library, failures);
