import { readFileSync } from "node:fs";

import type { Key } from "./bench-core.ts";
import { bench } from "./bench-core.ts";
import { openLibrary } from "./node-library.ts";
// Searches with conditions, in Node. The same work as the Chromium run, for a CPU profile and the list of statements.
// Usage: node --import @zotlit/config/sql-register conditions-node.ts <library.sqlite> <keys.json> <rounds> [text]
import { args, print } from "./script.ts";

const [LIBRARY, KEYS, ROUNDS, ONLY] = args("<library> <keys> [rounds] [only]");
const { db } = openLibrary(LIBRARY!);
const keys = (JSON.parse(readFileSync(KEYS!, "utf8")) as Key[]).filter(
  ({ kind }) => ONLY === undefined || kind === ONLY,
);
for (const row of await bench(db, keys, {
  mode: "conditions",
  rounds: Number(ROUNDS),
  textStart: 3,
})) {
  const sql = Object.values(row.phases).reduce((a, b) => a + b, 0);
  print(
    `${row.kind.padEnd(34)} ms ${row.ms.map((ms) => ms.toFixed(0)).join(" ")} | rows ${row.hits} | statements ${row.statements}, ${sql.toFixed(0)} ms`,
  );
  if (ONLY !== undefined)
    for (const [phase, ms] of Object.entries(row.phases)
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 6))
      print(ms.toFixed(0), "ms", phase);
}
