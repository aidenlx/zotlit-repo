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
import { refuseAgentOnHost } from "@zotlit/scripts/host-obsidian";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { Baseline } from "./baseline.ts";
import { addRun, boundsOf, RUNS_OF_NEVER, sameDevice } from "./baseline.ts";
import { buildOf, CHANGED, digestOf, trunkOf } from "./builds.ts";
import type { LoadGate } from "./load-gate.ts";
import { loadGateOf } from "./load-gate.ts";
import { ENOUGH_RUNS } from "./noise.ts";
import type { DeviceChoice, Hold, ScenarioName } from "./plan.ts";
import {
  ANY_IOS,
  cellName,
  cellsOf,
  deviceNameOf,
  DEVICES,
  holdsOf,
  PAPERS,
  SCENARIOS,
} from "./plan.ts";
import { median } from "./recording.ts";
import { floorReport, reportOf } from "./report.ts";
import type { Job, SessionResult } from "./session.ts";
import type { CellResult, Verdict, Visit } from "./verdict.ts";
import {
  brokenBy,
  HEAT_LIMITS,
  judge,
  onBusyMac,
  overall,
  slowerBy,
} from "./verdict.ts";

import { BUSY_LOAD_LIMIT } from "#startup-record.ts";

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
    choices: [ANY_IOS, ...Object.keys(DEVICES)] as DeviceChoice[],
    demandOption: true,
    describe: `a phone or iPad of the Device Slot, or an Obsidian on this Mac; ${ANY_IOS} is the first free one of the iphone and the ipad`,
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
    describe:
      "for --device desktop: minutes that each hold waits for a load under --max-load",
  })
  .option("max-load", {
    type: "number",
    default: BUSY_LOAD_LIMIT,
    describe:
      "for --device desktop: start under this 1-minute load average; a higher value gives no verdict and only shows that the tool works",
  })
  .option("store", {
    type: "boolean",
    default: false,
    describe: `add the run to baseline.json, with one build on both sides. A change of reader or stroke travel starts a new set of runs. At the same travel only the maintainer can raise a budget. A desktop run stores at a load under ${BUSY_LOAD_LIMIT}, a phone or iPad run at any load`,
  })
  .option("baselined", {
    type: "boolean",
    default: false,
    describe: "only the cells that have a baseline on this device",
  })
  .option("floors", {
    type: "boolean",
    default: false,
    describe:
      "print the smallest loss that fails, for each stored cell of this device, and measure nothing",
  })
  .epilogue(
    [
      "Scenarios:",
      ...Object.entries(SCENARIOS).map(
        ([name, { title, cells }]) =>
          `  ${name}: ${title}; ${cells.map(([paper, marks]) => `${paper}/${marks}`).join(", ")}`,
      ),
      "",
      "A run takes two holds of the device, each under 10 minutes: trunk, then the",
      "new build, and the other way round. The two visits of trunk are the control",
      "case: when they differ by more than the noise, the cell is not usable.",
      "Both builds use the stroke travel and upward stop point of trunk. If either",
      "end of a stroke falls outside the paper, the run stops.",
      "",
      `Take --device ${ANY_IOS} for a question that both the iphone and the ipad can judge. The`,
      "first hold takes the one that is free first, each later hold stays on it, and the",
      "report names it. To run again after a verdict that you doubt, name that device.",
      "",
      `The budget needs ${ENOUGH_RUNS} stored runs of the same reader with the same stroke`,
      "travel. A single page draw in a pinch fails where trunk",
      `had none in ${RUNS_OF_NEVER} stored runs or more: on the ipad and pixel. On the iphone trunk`,
      "draws a page now and then, so there it fails from 3 in 14 pinches.",
      "",
      '"same" covers only a loss above the floor of the metric. --floors prints each',
      `floor ("not known" with fewer than ${ENOUGH_RUNS} stored runs), and a report names`,
      "the metrics that are blind on its device. Take:",
      "  zoom: iphone, ipad and pixel; with 300 marks: pixel",
      "  scroll: iphone, ipad and pixel for the median frame gap; for undrawn pages",
      "    pixel, and the iphone in a scroll down",
      "  open at the last position: iphone, ipad and pixel",
      "  memory: the page process of each phone and iPad. The GPU process of iOS is",
      "    blind",
      "",
      "WebKit on the iPad ends the page of trunk in about 1 of 15 zoom visits. Such a",
      "run is not usable, and a page lost in the new build fails it: run it again",
      "before you believe a fail with that one reason, so plan two to four holds.",
      "",
      "A phone or iPad run starts at any load of this Mac, because the reader and its",
      "clock are on the device. The report records the load.",
      `A desktop run waits for a 1-minute load average under ${BUSY_LOAD_LIMIT}, because the reader runs`,
      "on this Mac.",
      "",
      `Exits: ${EXIT_ADMISSION_BLOCKED} another session kept the device for --wait, or a desktop run found`,
      "the load too high for --settle; 1 a build got worse or is over a budget; 3 a",
      "cell gives no verdict.",
      "",
      "Heat shows in a fixed CPU loop, compared inside a cell. Not usable:",
      `  scroll and open: a run starts more than ${slowerBy(HEAT_LIMITS.rested)} than another. The`,
      "    loop runs after the rest before each scroll down, and one time before the",
      "    opens of a visit. Heat that is gone at the next start, or that slows each",
      "    start alike, is not seen.",
      `  other cells: both ends of a visit are more than ${slowerBy(HEAT_LIMITS.warm)} than another.`,
      "The report prints these times and the heat.",
      "",
      'After "not usable", let the device rest and run again. Extra script heats the',
      "iphone, so a real loss can end that way too: take two in a row after a change",
      "as a suspect, not as a pass. After a fail with one single page draw on the ipad",
      "or pixel, run again too: trunk may draw one very rarely, so two in a row count.",
      "",
      "Output: .scratch/reader-bench/runs/<time>-<device>/report.md, and each",
      "recording as JSON.",
    ].join("\n"),
  )
  .strict()
  .version(false)
  .parse();

const { device } = options;
if (
  device === ANY_IOS &&
  (options.store || options.baselined || options.floors)
)
  throw new Error(
    "--store, --baselined and --floors need one device: name iphone or ipad",
  );
const readBaselines = async () =>
  JSON.parse(await readFile(BASELINE, "utf8")) as Baseline[];
const known = (await readBaselines()).filter((each) => each.device === device);
if (options.floors) {
  console.log(known.map(floorReport).join("\n"));
  process.exit();
}
if (device === "desktop") refuseAgentOnHost("reader-bench");
const loadGate = loadGateOf(options);
if (options.store && loadGate?.givesNoVerdict)
  throw new Error(
    `a desktop run with --store starts at a load under ${BUSY_LOAD_LIMIT}: leave out --max-load`,
  );
const root = await getWorkspaceRoot(import.meta.dirname);
const scratch = join(root, ".scratch", "reader-bench");
const cells = cellsOf({
  device,
  scenarios: options.scenario,
  papers: options.paper,
  marks: options.marks,
}).filter(
  (cell) =>
    !options.baselined || known.some(({ cells: all }) => cellName(cell) in all),
);
if (cells.length === 0) throw new Error("no cell fits these options");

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

let pinnedDevice: string = device;
const plans: Job["plans"] = {};

async function hold(index: number, { cells: held, order }: Hold) {
  const job: Job = {
    plans,
    device,
    cells: held,
    order,
    coolMsByDevice: Object.fromEntries(
      (await readBaselines()).map((each) => [each.device, each.loopMs]),
    ),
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
    pinnedDevice,
    "--wait",
    options.wait,
    "--",
  ];
  const [command, ...args] =
    device === "desktop" ? session : [...slot, ...session];
  const child = spawn(command!, args, { cwd: root, stdio: "inherit" });
  return new Promise<number>((resolve, reject) =>
    child
      .once("error", reject)
      .once("close", (code) => resolve(code ?? EXIT_ADMISSION_BLOCKED)),
  );
}

async function holdUnder(gate: LoadGate, index: number, held: Hold) {
  const end = performance.now() + options.settle * 60_000;
  for (;;) {
    const busy = gate.refusal(loadavg()[0]!);
    const code = busy ? EXIT_ADMISSION_BLOCKED : await hold(index, held);
    if (code !== EXIT_ADMISSION_BLOCKED) return code;
    if (performance.now() > end) {
      if (busy) console.error(`reader-bench: ${busy}`);
      return code;
    }
    await delay(POLL_MS);
  }
}

const holds = holdsOf(cells);
const visits = new Map<string, readonly Visit[]>();
let version: SessionResult["version"] | undefined;
let stopped = 0;
for (const [index, held] of holds.entries()) {
  console.log(
    `Hold ${index + 1} of ${holds.length}: ${held.cells.map(cellName).join(", ")}; ${held.order.join(", then ")}`,
  );
  stopped = await (loadGate
    ? holdUnder(loadGate, index, held)
    : hold(index, held));
  const kept = await readFile(join(out, `hold-${index}.json`), "utf8").catch(
    () => null,
  );
  if (kept !== null) {
    const result = JSON.parse(kept) as SessionResult;
    Object.assign(plans, result.plans);
    ({ version } = result);
    if (device === ANY_IOS) pinnedDevice = result.iosSerial ?? device;
    for (const { cell, visits: seen } of result.cells)
      visits.set(cell, [...(visits.get(cell) ?? []), ...seen]);
  }
  if (stopped !== 0) break;
}

const results = [...visits].map(([cell, seen]): CellResult => ({
  cell,
  travelPx: plans[cell]?.travelPx,
  visits: seen,
}));
if (version) {
  const today = started.slice(0, 10);
  const where = { device: deviceNameOf(device, version.model), ...version };
  // A run on another device can store its cells at the same time.
  const baselines = await readBaselines();
  const stored = baselines.find((each) => sameDevice(each, where));
  const reader = { commit: trunk.commit, digest: await digestOf(trunk) };
  const judged = results.map((result) => {
    const kept = stored?.cells[result.cell];
    const cell = judge(
      result,
      kept && boundsOf(kept, { ...reader, travelPx: result.travelPx }),
    );
    return loadGate?.givesNoVerdict ? onBusyMac(cell) : cell;
  });
  const report = reportOf(
    {
      device: where.device,
      version,
      base: reader,
      fresh: fresh.commit,
      date: today,
      stored,
    },
    results,
    judged,
  );
  await writeFile(join(out, "report.md"), report);
  console.log(`\n${report}\nThe report is in ${relative(root, out)}/report.md`);
  process.exitCode = EXITS[overall(judged)];
  if (options.store) {
    // The control needs a band, so it cannot say which runs may widen the band.
    const usable = results.filter((result) => {
      const reasons = brokenBy(result);
      if (reasons.length === 0) return true;
      console.error(
        `reader-bench: ${result.cell} is not stored: ${reasons.join("; ")}`,
      );
      return false;
    });
    const loops = usable.flatMap(({ visits: seen }) =>
      seen.map(({ loopMs }) => loopMs[0]),
    );
    if (loops.length > 0) {
      const next: Baseline = {
        ...where,
        loopMs: Math.min(stored?.loopMs ?? Infinity, median(loops)),
        cells: {
          ...stored?.cells,
          ...Object.fromEntries(
            usable.map(({ cell, visits: seen, travelPx }) => [
              cell,
              addRun(stored?.cells[cell], reader, {
                measured: today,
                travelPx,
                visits: seen,
              }),
            ]),
          ),
        },
      };
      await writeFile(
        BASELINE,
        JSON.stringify([...baselines.filter((each) => each !== stored), next]),
      );
      await $({ cwd: root })`pnpm exec oxfmt ${BASELINE}`;
    }
    process.exitCode =
      usable.length === results.length ? 0 : EXITS["not usable"];
  }
}
if (stopped !== 0) {
  console.error(
    `reader-bench: a hold ended with ${stopped}, so ${cells.length - results.length} of ${cells.length} cells have no numbers`,
  );
  process.exitCode = stopped;
}
