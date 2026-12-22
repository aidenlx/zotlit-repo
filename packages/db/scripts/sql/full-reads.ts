import { DatabaseSync } from "node:sqlite";

import type { Layout } from "./layouts.ts";

/** Zotero's vocabularies, one row for each Library, and the state of an index or a sync. */
const TABLES_NOT_GROWING_WITH_ITEMS = new Set([
  "baseFieldMappingsCombined",
  "creatorTypes",
  "fieldsCombined",
  "groups",
  "itemIndexMeta",
  "itemIndexSource",
  "itemTypes",
  "itemTypesCombined",
  "libraries",
  "replicaSyncLibraries",
  "unitIndexMeta",
]);

const connections = new Map<string, DatabaseSync>();
const open = (file: string) => new DatabaseSync(file, { readOnly: true });

/**
 * The growing tables that `sql` reads from one end to the other. The compiled program
 * gives the table, where a query plan gives an alias. After an indexed `max`, a `Goto`
 * leaves the loop before the step to a second row; a left join has one that goes back.
 */
export function fullReads(layout: Layout, sql: string): string[] {
  const database = connections.getOrInsertComputed(layout.file, open);
  const program = database.prepare(`explain ${sql}`).all() as {
    opcode: string;
    p1: number;
    p2: number;
  }[];
  const starts = new Set<number>();
  const full = new Set<number>();
  for (const [at, { opcode, p1 }] of program.entries()) {
    if (opcode === "Rewind" || opcode === "Last") starts.add(p1);
    const before = program[at - 1];
    const leaves = before?.opcode === "Goto" && before.p2 > at;
    const steps = opcode === "Next" || opcode === "Prev";
    if (opcode === "Count" || (steps && starts.has(p1) && !leaves))
      full.add(p1);
  }
  const tableAt = database.prepare(
    "select tbl_name as name from sqlite_schema where rootpage = ?",
  );
  return program
    .filter(
      ({ opcode, p1 }) =>
        (opcode === "OpenRead" || opcode === "OpenWrite") && full.has(p1),
    )
    .flatMap(({ p2 }) => tableAt.all(p2) as { name: string }[])
    .map(({ name }) => name)
    .filter((name) => !TABLES_NOT_GROWING_WITH_ITEMS.has(name));
}
