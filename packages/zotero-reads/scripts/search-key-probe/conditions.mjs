import { readFileSync } from "node:fs";

// The table of a run of searches with conditions. Usage: node conditions.mjs <run.json> [text of one search]
import { args, print } from "./script.ts";

const [runFile, text] = args("<run> [text]");

const runs = JSON.parse(readFileSync(runFile, "utf8"));
const only = text;
for (const name of new Set(runs.map((run) => run.name))) {
  const turns = runs.filter((run) => run.name === name);
  print(
    name,
    "load",
    turns.map(({ load }) => load.map((x) => x.toFixed(0)).join("-")).join(", "),
  );
  console.table(
    turns[0].rows
      .map((row, index) => {
        const all = turns.map(({ rows }) => rows[index]);
        const sql = Object.values(row.phases).reduce((a, b) => a + b, 0);
        return {
          search: row.kind,
          "ms by turn (first / again)": all
            .map(({ ms }) => ms.map((x) => x.toFixed(0)).join("/"))
            .join("  "),
          statements: row.statements,
          "sql ms": sql.toFixed(0),
          "engine ms": (row.ms.at(-1) - sql).toFixed(0),
          "peak MiB": (
            Math.max(...all.map(({ peak }) => peak)) /
            2 ** 20
          ).toFixed(1),
        };
      })
      .filter(({ search }) => !only || search.startsWith(only)),
  );
  if (only)
    for (const row of turns[0].rows.filter(({ kind }) =>
      kind.startsWith(only),
    )) {
      print(row.kind);
      for (const [phase, ms] of Object.entries(row.phases)
        .toSorted((a, b) => b[1] - a[1])
        .slice(0, 5))
        print("  ", ms.toFixed(0), "ms", phase);
    }
}
