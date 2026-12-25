import { readFileSync } from "node:fs";

// The memory peak of each search in a run. Usage: node peaks.mjs <run.json> [rows per run]
import { args, print } from "./script.ts";

const [file, count = "8"] = args("<run> [count]");
const MiB = 2 ** 20;
const runs = JSON.parse(readFileSync(file, "utf8"));
for (const [name, turns] of Map.groupBy(runs, (run) => run.name)) {
  const rows = turns[0].rows.map((row, index) => ({
    ...row,
    peaks: turns.map((turn) => turn.rows[index].peak / MiB),
  }));
  const top = (row) => Math.max(...row.peaks);
  print(
    `${name}: over 8 MiB ${rows.filter((row) => top(row) > 8).length} of ${rows.length}`,
  );
  print(
    "  ",
    rows
      .toSorted((a, b) => top(b) - top(a))
      .slice(0, Number(count))
      .map(
        (row) =>
          `${row.text} [${row.kind}] ${row.peaks.map((peak) => peak.toFixed(2)).join("/")}`,
      )
      .join("\n   "),
  );
  print(
    "  ",
    [...Map.groupBy(rows, (row) => row.kind)]
      .map(([kind, list]) => `${kind} ${Math.max(...list.map(top)).toFixed(2)}`)
      .join(", "),
  );
}
