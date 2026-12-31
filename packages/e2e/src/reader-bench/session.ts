import { readFile, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  acquireDesktopSlotOrExit,
  EXIT_ADMISSION_BLOCKED,
  SILENCE_LIMIT_MS,
} from "@zotlit/scripts/desktop-slot";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { desktopStage } from "./desktop-stage.ts";
import { installPageProbe } from "./page-probe.ts";
import { phoneStage } from "./phone-stage.ts";
import type { Cell, DeviceName, Side } from "./plan.ts";
import { cellName, COOL_SECONDS, DEVICES, PAPERS, startsCool } from "./plan.ts";
import type { Measured } from "./scenarios.ts";
import { probe, RUN } from "./scenarios.ts";
import type { BuildFolder, DeviceVersion, Stage } from "./stage.ts";
import type { CellResult, Visit } from "./verdict.ts";

import { busyReason } from "#startup-record.ts";

export interface Job {
  readonly device: DeviceName;
  readonly cells: readonly Cell[];
  readonly order: readonly Side[];
  /** The fixed CPU loop on the cool device, when a stored run knows it. */
  readonly coolMs: number | undefined;
  readonly builds: Record<Side, BuildFolder>;
  readonly papers: readonly string[];
  readonly maxLoad: number;
  readonly scratch: string;
  readonly result: string;
}

export interface SessionResult {
  readonly version: DeviceVersion;
  readonly cells: readonly CellResult[];
}

const load = () => loadavg()[0]!;
const started = performance.now();
const say = (message: string) =>
  console.log(
    `${((performance.now() - started) / 1000).toFixed(0).padStart(4)} s  ${message}`,
  );

const COOL_SHARE = 1.04;
const COOL_STEP_MS = 5000;

async function coolDown(stage: Stage, coolMs: number): Promise<void> {
  const from = performance.now();
  for (;;) {
    const loop = await probe<number>(stage, "loopMs");
    const waited = (performance.now() - from) / 1000;
    const isCool = loop <= coolMs * COOL_SHARE;
    if (isCool || waited > COOL_SECONDS) {
      say(
        `the fixed CPU loop takes ${loop.toFixed(0)} ms after ${waited.toFixed(0)} s of rest, ${coolMs.toFixed(0)} ms when cool`,
      );
      return;
    }
    await delay(COOL_STEP_MS);
  }
}

async function visit(
  stage: Stage,
  { cell, side, hz }: { cell: Cell; side: Side; hz: number },
): Promise<{ visit: Visit; raw: Measured["raw"] }> {
  const origin = () => stage.eval<number>("performance.timeOrigin");
  const before = { load: load(), loop: await probe<number>(stage, "loopMs") };
  const page = await origin();
  const reloaded = async () => Math.abs((await origin()) - page) > 1000;
  const measured = await RUN[cell.scenario]({ stage, cell, hz }).catch(
    async (error: unknown): Promise<Measured> => {
      if (!(await reloaded())) throw error;
      return { samples: {}, gestures: 0, lost: 0, raw: [] };
    },
  );
  const { samples, gestures, lost, raw } = measured;
  const isReloaded = await reloaded();
  if (isReloaded) await stage.eval(`(${installPageProbe.toString()})()`);
  return {
    visit: {
      side,
      samples,
      gestures,
      lost,
      load: [before.load, load()],
      loopMs: [before.loop, await probe<number>(stage, "loopMs")],
      reloaded: isReloaded,
    },
    raw,
  };
}

async function run(job: Job): Promise<void> {
  const { device, cells, order, builds, papers, scratch } = job;
  using _slot =
    device === "desktop"
      ? await acquireDesktopSlotOrExit({
          cwd: await getWorkspaceRoot(import.meta.dirname),
          command: "reader-bench",
          silenceMs: SILENCE_LIMIT_MS.measureQuery,
        })
      : undefined;
  const busy = busyReason(load(), job.maxLoad);
  if (busy) {
    console.error(`reader-bench: ${busy}`);
    process.exitCode = EXIT_ADMISSION_BLOCKED;
    return;
  }
  const used = new Set<string>(cells.map(({ paper }) => PAPERS[paper].file));
  const files = papers.filter((paper) => used.has(basename(paper)));
  await using held = new AsyncDisposableStack();
  const stage: Stage =
    device === "desktop"
      ? held.use(await desktopStage(scratch, files))
      : await phoneStage(await getWorkspaceRoot(import.meta.dirname), files);

  const visits = new Map<string, Visit[]>();
  let version: DeviceVersion | undefined;
  let { coolMs } = job;
  for (const side of order) {
    await stage.load(builds[side]);
    version ??= await stage.version();
    say(`${side} build ${builds[side].commit} is ready`);
    await stage.eval(`(${installPageProbe.toString()})()`);
    const hz =
      DEVICES[device].hz ??
      Math.round(1000 / (await probe<number>(stage, "frameMs")));
    coolMs ??= await probe<number>(stage, "loopMs");
    for (const cell of cells) {
      const name = cellName(cell);
      if (startsCool(name)) await coolDown(stage, coolMs);
      const { visit: seen, raw } = await visit(stage, { cell, side, hz });
      const all = [...(visits.get(name) ?? []), seen];
      visits.set(name, all);
      await writeFile(
        `${job.result}.${name.replaceAll("/", "-")}.${all.length}.raw.json`,
        JSON.stringify(raw),
      );
      const result: SessionResult = {
        version,
        cells: [...visits].map(([each, kept]) => ({
          cell: each,
          visits: kept,
        })),
      };
      await writeFile(job.result, JSON.stringify(result));
      say(
        `${name}, ${side}: ${seen.gestures - seen.lost} of ${seen.gestures} gestures, load ${seen.load.map((value) => value.toFixed(1)).join(" to ")}${seen.reloaded ? ", the page reloaded" : ""}`,
      );
    }
  }
}

const { job } = await yargs(hideBin(process.argv))
  .command("$0 <job>", "Run one hold of mise run reader-bench", (y) =>
    y.positional("job", { type: "string", demandOption: true }),
  )
  .strict()
  .version(false)
  .parse();
await run(JSON.parse(await readFile(String(job), "utf8")) as Job);
