import { readFileSync } from "node:fs";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

// The table of one or more result files. Usage: node summary.mjs <run.json>... [--kinds] [--slow] [--compare <name> <name>]
import { print } from "./script.ts";

const { files, kinds, slow, compare } = yargs(hideBin(process.argv))
  .command("$0 <files..>", "")
  .option("kinds", {
    type: "boolean",
    describe: "Split by the words and the letters of the last word",
  })
  .option("slow", { type: "boolean", describe: "List the slowest searches" })
  .option("compare", {
    type: "string",
    array: true,
    nargs: 2,
    describe: "Compare the answers of two runs",
  })
  .strict()
  .parseSync();
const runs = files.flatMap((file) => JSON.parse(readFileSync(file, "utf8")));
const at = (list, p) =>
  list.toSorted((a, b) => a - b)[
    Math.min(list.length - 1, Math.floor(p * list.length))
  ];
const middle = (list) => at(list, 0.5);
const f = (value) => value.toFixed(1);
const range = (list) =>
  `${f(middle(list))} (${f(Math.min(...list))}-${f(Math.max(...list))})`;
const names = [...new Set(runs.map(({ name }) => name))];
const perKey = (name, how) => {
  const turns = runs.filter((run) => run.name === name);
  return turns[0].rows.map((row, index) => ({
    ...row,
    ms: how(turns.flatMap((turn) => turn.rows[index].ms)),
  }));
};
console.table(
  names.map((name) => {
    const turns = runs.filter((run) => run.name === name);
    const values = turns.map(({ rows }) => rows.map(({ ms }) => middle(ms)));
    const fastest = perKey(name, (list) => Math.min(...list)).map(
      ({ ms }) => ms,
    );
    return {
      name,
      turns: turns.length,
      keys: values[0].length,
      "p50 (range of turns)": range(values.map((list) => at(list, 0.5))),
      "p95 (range of turns)": range(values.map((list) => at(list, 0.95))),
      max: range(values.map((list) => Math.max(...list))),
      "over 18 ms": `${range(
        values.map(
          (list) => (100 * list.filter((ms) => ms > 18).length) / list.length,
        ),
      )}%`,
      "fastest p50/p95": `${f(at(fastest, 0.5))}/${f(at(fastest, 0.95))}`,
      "peak MiB": f(
        Math.max(...turns.flatMap(({ rows }) => rows.map(({ peak }) => peak))) /
          2 ** 20,
      ),
      load: `${f(Math.min(...turns.flatMap(({ load }) => load ?? [0])))}-${f(Math.max(...turns.flatMap(({ load }) => load ?? [0])))}`,
    };
  }),
);
for (const name of names) {
  const keys = perKey(name, middle);
  const slowest = keys
    .toSorted((a, b) => b.ms - a.ms)
    .slice(0, Math.ceil(keys.length * 0.1));
  const phases = (rows) => {
    const sums = {};
    for (const row of rows)
      for (const [phase, ms] of Object.entries(row.phases))
        sums[phase] = (sums[phase] ?? 0) + ms / rows.length;
    return sums;
  };
  const all = phases(keys);
  const top = phases(slowest);
  const total = (sums) => Object.values(sums).reduce((a, b) => a + b, 0);
  print(`${name}: mean ms by phase`);
  console.table(
    Object.fromEntries(
      Object.keys({ ...all, ...top })
        .toSorted((a, b) => (top[b] ?? 0) - (top[a] ?? 0))
        .map((phase) => [
          phase,
          {
            "all keys": f(all[phase] ?? 0),
            "slowest 10 % of the keys": f(top[phase] ?? 0),
            "share of slow": `${((100 * (top[phase] ?? 0)) / total(top)).toFixed(0)}%`,
          },
        ]),
    ),
  );
  if (kinds)
    console.table(
      [
        ...Map.groupBy(keys, ({ text }) => {
          const words = text.split(" ");
          const last = words.at(-1).length;
          return `${Math.min(words.length, 3)} words, last of ${last < 3 ? "1-2" : last >= 5 ? "5+" : last}`;
        }),
      ]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([group, rows]) => ({
          group,
          keys: rows.length,
          p50: f(
            at(
              rows.map(({ ms }) => ms),
              0.5,
            ),
          ),
          p95: f(
            at(
              rows.map(({ ms }) => ms),
              0.95,
            ),
          ),
          "over 18": rows.filter(({ ms }) => ms > 18).length,
        })),
    );
  if (slow)
    console.table(
      slowest.slice(0, 25).map(({ text, ms, hits, inside, phases, peak }) => ({
        text,
        ms: f(ms),
        hits,
        inside,
        peak: f(peak / 2 ** 20),
        phases: Object.entries(phases)
          .toSorted((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([phase, value]) => `${phase} ${f(value)}`)
          .join(", "),
      })),
    );
}
if (compare) {
  const [a, b] = compare;
  const x = perKey(a, middle);
  const y = perKey(b, middle);
  print(
    `answers that differ between ${a} and ${b}:`,
    x.filter((row, index) => row.order !== y[index].order).length,
    "of",
    x.length,
    "| first 10 differ:",
    x.filter((row, index) => row.first.join() !== y[index].first.join()).length,
    "| mean share of the first 10 that is the same:",
    (
      x.reduce(
        (sum, row, index) =>
          sum +
          (row.first.length === 0
            ? 1
            : row.first.filter((id) => y[index].first.includes(id)).length /
              row.first.length),
        0,
      ) / x.length
    ).toFixed(3),
    "| first row differs:",
    x.filter((row, index) => row.first[0] !== y[index].first[0]).length,
    "| hits differ:",
    x.filter((row, index) => row.hits !== y[index].hits).length,
  );
}
