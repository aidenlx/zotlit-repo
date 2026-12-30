import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { EXIT_ADMISSION_BLOCKED } from "@zotlit/scripts/desktop-slot";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { buildOf, CHANGED, trunkOf } from "./builds.ts";
import type { Cell, DeviceName, ScenarioName } from "./plan.ts";
import {
  cellName,
  cellsOf,
  DEVICES,
  holdsOf,
  PAPERS,
  SCENARIOS,
} from "./plan.ts";
import { reportOf } from "./report.ts";
import type { Job, SessionResult } from "./session.ts";
import type { Baseline, CellResult, Verdict } from "./verdict.ts";
import { judge, onBusyMac, overall, sameDevice, storeCell } from "./verdict.ts";

import { busyReason } from "#startup-record.ts";

const BUSY_LOAD_LIMIT = 6;
const BASELINE = join(import.meta.dirname, "baseline.json");
const POLL_MS = 15_000;
const EXITS: Record<Verdict, number> = {
  pass: 0,
  fail: 1,
  "not usable": 3,
  "no baseline": 3,
};

const options = await yargs(hideBin(process.argv))
  .scriptName("mise run reader-bench --")
  .usage(
    "$0 --device <device>\n\nMeasure zoom, scroll, opening and memory of ZotLit Reader on a real device, with two production builds in turns, and compare them with each other and with the stored budgets.",
  )
  .option("device", {
    choices: Object.keys(DEVICES) as DeviceName[],
    demandOption: true,
    describe: "a phone or iPad of the Device Slot, or an Obsidian on this Mac",
  })
  .option("scenario", {
    type: "array",
    choices: Object.keys(SCENARIOS) as ScenarioName[],
    describe: "only these scenarios",
  })
  .option("paper", {
    type: "array",
    choices: Object.keys(PAPERS),
    describe: "only these papers",
  })
  .option("marks", {
    type: "array",
    number: true,
    describe: "only these numbers of marks: 0, 300 or 2000",
  })
  .option("base", {
    type: "string",
    describe:
      "the commit to compare with (default: where this branch left origin/next)",
  })
  .option("new", {
    type: "string",
    default: ".",
    describe: "the commit to judge, or . for this checkout as it is",
  })
  .option("wait", {
    type: "string",
    default: "35m",
    describe: "how long to wait for the device",
  })
  .option("settle", {
    type: "number",
    default: 10,
    describe: "minutes that each hold waits for a quiet Mac",
  })
  .option("max-load", {
    type: "number",
    default: BUSY_LOAD_LIMIT,
    describe:
      "refuse at or above this 1-minute load average; a higher value gives no verdict and only shows that the tool works",
  })
  .option("store", {
    type: "boolean",
    default: false,
    describe:
      "store the numbers in baseline.json, with one build on both sides. A budget only gets stricter: the maintainer edits the file to raise one",
  })
  .epilogue(
    [
      "Scenarios:",
      ...Object.entries(SCENARIOS).map(
        ([name, { title, cells }]) =>
          `  ${name}: ${title}; ${cells.map(([paper, marks]) => `${paper}/${marks}`).join(", ")}`,
      ),
      "",
      "Each hold of the device stays under 10 minutes and visits trunk, the new",
      "build, and trunk again. The two visits of trunk are the control case: when",
      "they differ by more than the noise band, the cell is not usable.",
      "",
      `Refuses with exit ${EXIT_ADMISSION_BLOCKED} while the 1-minute load average is at or above ${BUSY_LOAD_LIMIT}`,
      "or another session has the device. Other exits: 1 a build got worse or is",
      "over a budget, 3 a cell gives no verdict.",
      "",
      "Output: .scratch/reader-bench/runs/<time>-<device>/report.md, and each",
      "recording as JSON.",
    ].join("\n"),
  )
  .strict()
  .version(false)
  .parse();

const { device } = options;
if (options.store && options.maxLoad > BUSY_LOAD_LIMIT)
  throw new Error("--store needs a quiet Mac: leave out --max-load");
const root = await getWorkspaceRoot(import.meta.dirname);
const scratch = join(root, ".scratch", "reader-bench");
const cells = cellsOf({
  scenarios: options.scenario,
  papers: options.paper,
  marks: options.marks,
}).filter(({ scenario }) => device !== "desktop" || scenario !== "takeover");
if (cells.length === 0)
  throw new Error("no cell has this scenario, paper and number of marks");

const base = options.base ?? (await trunkOf(root));
const [trunk, fresh] = [
  await buildOf(options.store ? options.new : base, { root, scratch }),
  await buildOf(options.new, { root, scratch }),
];
if (options.store && fresh.commit.endsWith(CHANGED))
  throw new Error("--store needs a commit: this checkout has changes");
const papers = join(scratch, "papers");
const files = Object.values(PAPERS).map(({ file }) => join(papers, file));
if (!files.every((file) => existsSync(file)))
  await $`mise x uv@0.13.13 -- uv run --script ${join(import.meta.dirname, "make-papers.py")} ${papers}`;

const started = Temporal.Now.instant().toString().slice(0, 19);
const out = join(scratch, "runs", `${started.replaceAll(":", "-")}-${device}`);
await mkdir(out, { recursive: true });

async function quiet(end: number): Promise<string | undefined> {
  for (;;) {
    const reason = busyReason(loadavg()[0]!, options.maxLoad);
    if (!reason || performance.now() > end) return reason;
    await delay(POLL_MS);
  }
}

async function hold(index: number, held: readonly Cell[]): Promise<number> {
  const job: Job = {
    device,
    cells: held,
    builds: { base: trunk, new: fresh },
    papers: files,
    maxLoad: options.maxLoad,
    scratch,
    result: join(out, `hold-${index}.json`),
  };
  const path = join(out, `hold-${index}.job.json`);
  await writeFile(path, JSON.stringify(job));
  const session = [
    process.execPath,
    join(import.meta.dirname, "session.ts"),
    path,
  ];
  const slot = [
    "pnpm",
    "--silent",
    "device-slot",
    "run",
    "--measure",
    "--device",
    device,
    "--wait",
    options.wait,
    "--",
  ];
  const [command, ...args] =
    device === "desktop" ? session : [...slot, ...session];
  const child = spawn(command!, args, { cwd: root, stdio: "inherit" });
  return new Promise((resolve, reject) =>
    child
      .once("error", reject)
      .once("close", (code) => resolve(code ?? EXIT_ADMISSION_BLOCKED)),
  );
}

const holds = holdsOf(cells);
const results: CellResult[] = [];
let version: SessionResult["version"] | undefined;
let stopped = 0;
for (const [index, held] of holds.entries()) {
  console.log(
    `Hold ${index + 1} of ${holds.length}: ${held.map(cellName).join(", ")}`,
  );
  const end = performance.now() + options.settle * 60_000;
  // The Mac can become busy while the hold waits for its device.
  do {
    const busy = await quiet(end);
    if (busy) console.error(`reader-bench: ${busy}`);
    stopped = busy ? EXIT_ADMISSION_BLOCKED : await hold(index, held);
  } while (stopped === EXIT_ADMISSION_BLOCKED && performance.now() < end);
  const kept = await readFile(join(out, `hold-${index}.json`), "utf8").catch(
    () => null,
  );
  if (kept !== null) {
    const result = JSON.parse(kept) as SessionResult;
    ({ version } = result);
    results.push(...result.cells);
  }
  if (stopped !== 0) break;
}

if (version) {
  const today = started.slice(0, 10);
  const where = { device, ...version };
  const baselines = JSON.parse(await readFile(BASELINE, "utf8")) as Baseline[];
  const stored = baselines.find((each) => sameDevice(each, where));
  const judged = results.map((result) => {
    const cell = judge(result, stored?.cells[result.cell]?.metrics);
    return options.maxLoad > BUSY_LOAD_LIMIT ? onBusyMac(cell) : cell;
  });
  const report = reportOf(
    { device, version, base: trunk.commit, fresh: fresh.commit, date: today },
    results,
    judged,
  );
  await writeFile(join(out, "report.md"), report);
  console.log(`\n${report}\nThe report is in ${relative(root, out)}/report.md`);
  process.exitCode = EXITS[overall(judged)];
  if (options.store) {
    const kept = results.flatMap((result) => {
      const metrics = storeCell(
        result,
        fresh.commit,
        stored?.cells[result.cell],
      );
      if (judge(result, metrics).verdict !== "not usable")
        return [
          [
            result.cell,
            { measured: today, commit: fresh.commit, metrics },
          ] as const,
        ];
      console.error(
        `reader-bench: ${result.cell} is not usable, so not stored`,
      );
      return [];
    });
    const next: Baseline = {
      ...where,
      cells: { ...stored?.cells, ...Object.fromEntries(kept) },
    };
    await writeFile(
      BASELINE,
      `${JSON.stringify([...baselines.filter((each) => each !== stored), next], null, 2)}\n`,
    );
    process.exitCode = kept.length === results.length ? 0 : EXITS["not usable"];
  }
}
if (stopped !== 0) {
  console.error(
    `reader-bench: a hold ended with ${stopped}, so ${cells.length - results.length} of ${cells.length} cells have no numbers`,
  );
  process.exitCode = stopped;
}
